import React, { useState, useEffect, useRef } from 'react';
import { View, Text, Button, ScrollView, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import mqtt from 'mqtt';
import { BleManager, Device } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { PermissionsAndroid, Platform } from 'react-native'
// ⚙️ Cấu hình EMQX MQTT Broker
const BROKER_URL = 'ws://172.20.10.3:8083/mqtt';
const USERNAME: string = 'minh'; // Để '' nếu không cần authentication
const PASSWORD: string = 'a12345678'; // Để '' nếu không cần authentication
const TOPIC = 'rtk/rtcm3';

// Nordic UART Service (NUS) - UUID CHUẨN
export const NORDIC_UART_SERVICE = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';

// Characteristic để NHẬN từ ESP32 → App (Notify)
export const NORDIC_RX_UUID = '6E400003-B5A3-F393-E0A9-E50E24DCCA9E';

// Characteristic để GỬI từ App → ESP32 (Write)
export const NORDIC_TX_UUID = '6E400002-B5A3-F393-E0A9-E50E24DCCA9E';

const SERVICE_UUID = NORDIC_UART_SERVICE;
const CHAR_UUID = NORDIC_TX_UUID; // Dùng TX để gửi RTCM
const CHUNK_SIZE = 180;

const bleManager = new BleManager();

export default function App() {
  const [logs, setLogs] = useState<string[]>([]);
  const [client, setClient] = useState<mqtt.MqttClient | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isConnectingMQTT, setIsConnectingMQTT] = useState(false); // Loading state cho MQTT
  const [receivedMessages, setReceivedMessages] = useState<string[]>([]);
  const [bleDevice, setBleDevice] = useState<Device | null>(null);
  const [isBleConnected, setIsBleConnected] = useState(false); // State riêng cho BLE connection
  const [isConnectingBLE, setIsConnectingBLE] = useState(false); // Loading state cho BLE
  const bleDeviceRef = useRef<Device | null>(null); // Ref để tránh closure issue
  const isSendingRef = useRef(false);
  const messageQueueRef = useRef<Uint8Array[]>([]);
  const mqttTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Ref cho MQTT timeout

  // State cho coordinates và BLE data
  const [coordinates, setCoordinates] = useState<{
    heading: number;
    lat: number;
    lon: number;
  } | null>(null);
  const [bleDataLogs, setBleDataLogs] = useState<string[]>([]);
  const monitorSubscriptionRef = useRef<any>(null);

  const log = (msg: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setLogs(prev => [`${timestamp} ${msg}`, ...prev]);
    console.log(`[${timestamp}] ${msg}`);
  };

 async function requestBlePermissions() {
  if (Platform.OS !== 'android') return true

  if (Platform.Version >= 31) {
    const res = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    ])

    console.log('BLE permission result:', res)

    return (
      res['android.permission.BLUETOOTH_SCAN'] === 'granted' &&
      res['android.permission.BLUETOOTH_CONNECT'] === 'granted'
    )
  }

  // Android <= 11
  const res = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
  )

  return res === PermissionsAndroid.RESULTS.GRANTED
}

  // Helper để set BLE device và đồng bộ với ref
  const setBleDeviceAndRef = (device: Device | null) => {
    setBleDevice(device);
    bleDeviceRef.current = device;
    setIsBleConnected(device !== null); // Update BLE connection status
    console.log(
      '[DEBUG] setBleDeviceAndRef called, device:',
      device ? 'exists' : 'null',
    );
  };
  const connectBLE = (): Promise<Device> => {
    return new Promise(async (resolve, reject) => {
      const ok = await requestBlePermissions()
      if (!ok) {
        log('❌ BLE permission denied')
        return
      }
      // Check if already connected
      if (bleDevice) {
        try {
          const isConnected = await bleDevice.isConnected();
          if (isConnected) {
            log('✅ BLE already connected');
            resolve(bleDevice);
            return;
          }
          // Device state is invalid, clear it
          setBleDeviceAndRef(null);
        } catch (e) {
          // Device state is invalid, clear it
          setBleDeviceAndRef(null);
        }
      }
      
      log('🔍 Scanning BLE for AgriBeacon RTK...');
      console.log(
        '[DEBUG] Starting BLE scan - looking for device name: AgriBeacon RTK',
      );

      const timeout = setTimeout(() => {
        bleManager.stopDeviceScan();
        log('❌ BLE scan timeout - AgriBeacon RTK not found after 30 seconds');
        console.log('[DEBUG] BLE scan timeout');
        reject(new Error('BLE scan timeout - AgriBeacon RTK not found'));
      }, 30000); // 30 second timeout

      // Scan tất cả devices và match theo tên chính xác
      bleManager.startDeviceScan(null, null, async (error, device) => {
        if (error) {
          clearTimeout(timeout);
          bleManager.stopDeviceScan();
          log(`❌ BLE scan error: ${error.message}`);
          console.error('[DEBUG] BLE scan error:', error);
          reject(error);
          return;
        }

        // Log devices có tên để debug
        if (device && device.name) {
          console.log(
            `[DEBUG] Found device: ${device.name} (ID: ${device.id})`,
          );
        }

        // Match chính xác tên "AgriBeacon RTK"
        if (device && device.name === 'AgriBeacon RTK') {
          clearTimeout(timeout);
          log('🎯 Found AgriBeacon RTK');
          console.log('[DEBUG] Found AgriBeacon RTK, ID:', device.id);
          bleManager.stopDeviceScan();

          try {
            // Check if device is already connected before connecting
            const isConnected = await device.isConnected();
            if (isConnected) {
              log('✅ Device already connected, reusing connection');

              try {
                await device.discoverAllServicesAndCharacteristics();
                console.log(
                  '[DEBUG] Discovery completed for already connected device',
                );
              } catch (discoverError: any) {
                log(`❌ Discovery failed: ${discoverError?.message}`);
                console.error('[DEBUG] Discovery error:', discoverError);
                throw discoverError;
              }

              // Log all services để debug
              let services;
              try {
                services = await device.services();
                console.log(
                  '[DEBUG] All services discovered:',
                  services.length,
                );
                services.forEach((svc, idx) => {
                  console.log(`[DEBUG] Service ${idx}: ${svc.uuid}`);
                  log(`Service ${idx}: ${svc.uuid}`);
                });
              } catch (servicesError: any) {
                log(`❌ Failed to get services: ${servicesError?.message}`);
                console.error('[DEBUG] Services error:', servicesError);
                throw servicesError;
              }

              // Tìm service object từ danh sách services
              const targetService = services.find(
                s => s.uuid.toLowerCase() === SERVICE_UUID.toLowerCase(),
              );

              if (!targetService) {
                log(
                  `⚠️ Service ${SERVICE_UUID} not found in discovered services`,
                );
                console.log(
                  '[DEBUG] Looking for service:',
                  SERVICE_UUID.toLowerCase(),
                );
                console.log(
                  '[DEBUG] Available services:',
                  services.map(s => ({
                    uuid: s.uuid,
                    uuidLower: s.uuid.toLowerCase(),
                  })),
                );
                throw new Error(`Service ${SERVICE_UUID} not found`);
              }

              log(`✅ Found service: ${targetService.uuid}`);

              // Verify characteristic exists - dùng service object
              let characteristics;
              try {
                console.log(
                  `[DEBUG] Getting characteristics for service: ${targetService.uuid}`,
                );
                characteristics = await targetService.characteristics();
                console.log(
                  '[DEBUG] Characteristics for service:',
                  characteristics.length,
                );

                if (characteristics.length === 0) {
                  log(
                    `⚠️ No characteristics found for service ${targetService.uuid}`,
                  );
                  throw new Error(
                    `No characteristics found for service ${targetService.uuid}`,
                  );
                }

                // Log all characteristics
                characteristics.forEach((char, idx) => {
                  console.log(`[DEBUG] Characteristic ${idx}: ${char.uuid}`);
                  log(`Char ${idx}: ${char.uuid}`);
                });
              } catch (charError: any) {
                const charErrorMsg = charError?.message || 'Unknown';
                log(`❌ Failed to get characteristics: ${charErrorMsg}`);
                console.error('[DEBUG] Characteristics error:', charError);
                throw charError;
              }

              const targetChar = characteristics.find(
                c => c.uuid.toLowerCase() === CHAR_UUID.toLowerCase(),
              );
              if (!targetChar) {
                log(`⚠️ Characteristic ${CHAR_UUID} not found in list`);
                console.log(
                  '[DEBUG] Available characteristics:',
                  characteristics.map(c => c.uuid),
                );
                throw new Error(`Characteristic ${CHAR_UUID} not found`);
              }
              log(`✅ Found characteristic: ${CHAR_UUID}`);

              // Request MTU để support payload lớn hơn
              try {
                await device.requestMTU(247);
                log('✅ MTU requested: 247');
              } catch (e: any) {
                log(`⚠️ MTU request failed: ${e.message} (continuing anyway)`);
              }

              setBleDeviceAndRef(device);
              setIsBleConnected(true);
              log('✅ BLE connected and ready');
              // Start monitoring RX characteristic - truyền services đã discover
              startMonitoringBLE(device, services).catch(e => {
                log(`⚠️ Failed to start monitoring: ${e.message}`);
              });
              resolve(device);
              return;
            }

            // Connect if not already connected
            log('🔌 Connecting to device...');
            console.log('[DEBUG] Attempting to connect to device...');

            let connected: Device;
            try {
              connected = await device.connect();
              console.log('[DEBUG] Device connected successfully');
              log('✅ Device connected');
            } catch (connectError: any) {
              const connectErrorMsg = connectError?.message || 'Unknown';
              const connectErrorReason = connectError?.reason || 'No reason';
              log(`❌ Connect failed: ${connectErrorMsg}`);
              console.error('[DEBUG] Connect error details:', {
                message: connectErrorMsg,
                reason: connectErrorReason,
                errorCode: connectError?.errorCode,
                attErrorCode: connectError?.attErrorCode,
                error: connectError,
              });
              throw connectError;
            }

            try {
              console.log(
                '[DEBUG] Discovering services and characteristics...',
              );
              log('🔍 Discovering services...');
              await connected.discoverAllServicesAndCharacteristics();
              console.log('[DEBUG] Discovery completed');
            } catch (discoverError: any) {
              const discoverErrorMsg = discoverError?.message || 'Unknown';
              log(`❌ Discovery failed: ${discoverErrorMsg}`);
              console.error('[DEBUG] Discovery error:', discoverError);
              throw discoverError;
            }

            // Log all services để debug
            let services;
            try {
              services = await connected.services();
              console.log('[DEBUG] All services discovered:', services.length);
              services.forEach((svc, idx) => {
                console.log(`[DEBUG] Service ${idx}: ${svc.uuid}`);
                log(`Service ${idx}: ${svc.uuid}`);
              });
            } catch (servicesError: any) {
              log(`❌ Failed to get services: ${servicesError?.message}`);
              console.error('[DEBUG] Services error:', servicesError);
              throw servicesError;
            }

            // Tìm service object từ danh sách services
            const targetService = services.find(
              s => s.uuid.toLowerCase() === SERVICE_UUID.toLowerCase(),
            );

            if (!targetService) {
              log(
                `⚠️ Service ${SERVICE_UUID} not found in discovered services`,
              );
              console.log(
                '[DEBUG] Looking for service:',
                SERVICE_UUID.toLowerCase(),
              );
              console.log(
                '[DEBUG] Available services:',
                services.map(s => ({
                  uuid: s.uuid,
                  uuidLower: s.uuid.toLowerCase(),
                })),
              );
              throw new Error(`Service ${SERVICE_UUID} not found`);
            }

            log(`✅ Found service: ${targetService.uuid}`);

            // Verify characteristic exists - dùng service object thay vì UUID string
            let characteristics;
            try {
              console.log(
                `[DEBUG] Getting characteristics for service: ${targetService.uuid}`,
              );
              characteristics = await targetService.characteristics();
              console.log(
                '[DEBUG] Characteristics for service:',
                characteristics.length,
              );

              if (characteristics.length === 0) {
                log(
                  `⚠️ No characteristics found for service ${targetService.uuid}`,
                );
                throw new Error(
                  `No characteristics found for service ${targetService.uuid}`,
                );
              }

              // Log all characteristics
              characteristics.forEach((char, idx) => {
                console.log(`[DEBUG] Characteristic ${idx}: ${char.uuid}`);
                log(`Char ${idx}: ${char.uuid}`);
              });
            } catch (charError: any) {
              const charErrorMsg = charError?.message || 'Unknown';
              log(`❌ Failed to get characteristics: ${charErrorMsg}`);
              console.error('[DEBUG] Characteristics error:', charError);
              throw charError;
            }

            const targetChar = characteristics.find(
              c => c.uuid.toLowerCase() === CHAR_UUID.toLowerCase(),
            );
            if (!targetChar) {
              log(`⚠️ Characteristic ${CHAR_UUID} not found in list`);
              console.log(
                '[DEBUG] Available characteristics:',
                characteristics.map(c => c.uuid),
              );
              throw new Error(`Characteristic ${CHAR_UUID} not found`);
            }
            log(`✅ Found characteristic: ${CHAR_UUID}`);

            // Request MTU để support payload lớn hơn
            try {
              await connected.requestMTU(247);
              log('✅ MTU requested: 247');
            } catch (e: any) {
              log(`⚠️ MTU request failed: ${e.message} (continuing anyway)`);
            }

            setBleDeviceAndRef(connected);
            setIsBleConnected(true);
            log('✅ BLE connected and ready');
            // Start monitoring RX characteristic - truyền services đã discover
            startMonitoringBLE(connected, services).catch(e => {
              log(`⚠️ Failed to start monitoring: ${e.message}`);
            });
            resolve(connected);
          } catch (e: any) {
            const errorMsg = e.message || 'Unknown error';
            const errorReason = e.reason || 'No reason provided';
            log(`❌ BLE connect failed: ${errorMsg}`);
            console.error('[DEBUG] BLE connect error:', e);
            console.error('[DEBUG] Error message:', errorMsg);
            console.error('[DEBUG] Error reason:', errorReason);
            console.error('[DEBUG] Error code:', e.errorCode);
            console.error('[DEBUG] Error attErrorCode:', e.attErrorCode);
            console.error('[DEBUG] Error stack:', e.stack);

            // If device is already connected, try to use it
            if (e.message?.includes('already connected')) {
              try {
                log('🔄 Device already connected, attempting to reuse...');
                await device.discoverAllServicesAndCharacteristics();

                // Lấy services
                let services;
                try {
                  services = await device.services();
                  console.log(
                    '[DEBUG] Services found for reuse:',
                    services.length,
                  );
                } catch (servicesError: any) {
                  log(`⚠️ Failed to get services: ${servicesError?.message}`);
                  throw servicesError;
                }

                // Request MTU
                try {
                  await device.requestMTU(247);
                  log('✅ MTU requested: 247');
                } catch (mtuError: any) {
                  log(
                    `⚠️ MTU request failed: ${mtuError.message} (continuing anyway)`,
                  );
                }

                setBleDeviceAndRef(device);
                setIsBleConnected(true);
                log('✅ BLE connected (reused existing connection)');
                // Start monitoring RX characteristic - truyền services
                startMonitoringBLE(device, services).catch(e => {
                  log(`⚠️ Failed to start monitoring: ${e.message}`);
                });
                resolve(device);
              } catch (reuseError) {
                log('❌ Failed to reuse connection');
                console.error(reuseError);
                reject(reuseError);
              }
            } else {
              reject(e);
            }
          }
        }
      });
    });
  };

  const sendRTCMToBLE = async (rtcm: Uint8Array) => {
  const device = bleDeviceRef.current;
  // Chỉ gửi khi BLE đã connected
  if (!device || !isBleConnected || isSendingRef.current) return;

  isSendingRef.current = true;

  try {
    const isConnected = await device.isConnected();
    if (!isConnected) {
      setBleDeviceAndRef(null);
      setIsBleConnected(false);
      return;
    }

    const CHUNK_SIZE = 120;

    for (let i = 0; i < rtcm.length; i += CHUNK_SIZE) {
      const chunk = rtcm.slice(i, i + CHUNK_SIZE);
      const base64 = Buffer.from(chunk).toString('base64');

      await device.writeCharacteristicWithResponseForService(
        SERVICE_UUID,
        CHAR_UUID,
        base64,
      );

      await new Promise(r => setTimeout(r, 20));
    }

    console.log('✅ RTCM sent safely');
  } catch (e: any) {
    console.error('❌ BLE send error:', e.message);
    setBleDeviceAndRef(null);
    setIsBleConnected(false);
  } finally {
    isSendingRef.current = false;
  }
};

  // Xử lý queue messages tuần tự
  const processMessageQueue = async () => {
    console.log('[DEBUG] processMessageQueue called');
    console.log('[DEBUG] isSendingRef.current:', isSendingRef.current);
    console.log('[DEBUG] queue length:', messageQueueRef.current.length);

    if (isSendingRef.current || messageQueueRef.current.length === 0) {
      console.log(
        '[DEBUG] Skipping queue processing - already sending or queue empty',
      );
      return;
    }

    console.log('[DEBUG] Starting queue processing');
    isSendingRef.current = true;

    while (messageQueueRef.current.length > 0) {
      const rtcm = messageQueueRef.current.shift();
      console.log(
        '[DEBUG] Processing message from queue, remaining:',
        messageQueueRef.current.length,
      );

      if (rtcm) {
        await sendRTCMToBLE(rtcm);
        // Delay giữa các messages để ESP32 kịp xử lý (writeWithoutResponse nhanh hơn)
        await new Promise(resolve => setTimeout(resolve, 20)); // 20ms delay giữa messages
      }
    }

    console.log('[DEBUG] Queue processing completed');
    isSendingRef.current = false;
  };

  // Monitor BLE characteristic để nhận data từ ESP32
  const startMonitoringBLE = async (device: Device, services: any[]) => {
    try {
      console.log('[DEBUG] Starting BLE monitoring for RX characteristic...');
      log('📡 Starting BLE monitoring...');

      // Tìm service object từ services đã được truyền vào
      const targetService = services.find(
        s => s.uuid.toLowerCase() === SERVICE_UUID.toLowerCase(),
      );

      if (!targetService) {
        log(`⚠️ Service ${SERVICE_UUID} not found`);
        console.log(
          '[DEBUG] Available services:',
          services.map(s => s.uuid),
        );
        throw new Error(`Service ${SERVICE_UUID} not found`);
      }

      console.log(`[DEBUG] Using service: ${targetService.uuid}`);

      // Tìm RX characteristic - dùng service object
      let characteristics;
      try {
        console.log(
          `[DEBUG] Getting characteristics for service: ${targetService.uuid}`,
        );
        characteristics = await targetService.characteristics();
        console.log('[DEBUG] Characteristics found:', characteristics.length);
        characteristics.forEach((char: any, idx: number) => {
          console.log(`[DEBUG] Characteristic ${idx}: ${char.uuid}`);
        });
      } catch (charError: any) {
        const charErrorMsg = charError?.message || 'Unknown';
        const charErrorReason = charError?.reason || 'No reason';
        log(`❌ Failed to get characteristics: ${charErrorMsg}`);
        console.error('[DEBUG] Characteristics error:', {
          message: charErrorMsg,
          reason: charErrorReason,
          errorCode: charError?.errorCode,
          attErrorCode: charError?.attErrorCode,
          error: charError,
        });
        throw charError;
      }

      const rxChar = characteristics.find(
        (c: any) => c.uuid.toLowerCase() === NORDIC_RX_UUID.toLowerCase(),
      );

      if (!rxChar) {
        log(`⚠️ RX characteristic ${NORDIC_RX_UUID} not found`);
        console.log(
          '[DEBUG] Available characteristics:',
          characteristics.map((c: any) => c.uuid),
        );
        console.log('[DEBUG] Looking for:', NORDIC_RX_UUID.toLowerCase());
        return;
      }

      log(`✅ Found RX characteristic: ${NORDIC_RX_UUID}`);

      // Subscribe to notifications
      let subscription;
      try {
        subscription = rxChar.monitor((error: any, characteristic: any) => {
          if (error) {
            log(`❌ BLE monitor error: ${error.message}`);
            console.error('[DEBUG] BLE monitor error:', error);
            // Nếu lỗi do disconnect, update state
            if (error.message?.includes('disconnected') || error.message?.includes('Device')) {
              setBleDeviceAndRef(null);
              setIsBleConnected(false);
              log('⚠️ BLE device disconnected');
            }
            return;
          }

          if (!characteristic?.value) {
            return;
          }

          // Decode data từ base64
          const data = Buffer.from(characteristic.value, 'base64').toString(
            'utf-8',
          );
          console.log('[DEBUG] BLE data received:', data);

          // Parse data dạng "H:0|0|0" (có thể có nhiều dòng)
          const parseCoordinate = (line: string) => {
            const match = line.match(/H:([-\d.]+)\|([-\d.]+)\|([-\d.]+)/);
            if (match) {
              const heading = parseFloat(match[1]);
              const lat = parseFloat(match[2]);
              const lon = parseFloat(match[3]);
              return { heading, lat, lon };
            }
            return null;
          };

          // Xử lý từng dòng (split by \n hoặc \r\n)
          const lines = data.split(/\r?\n/).filter(line => line.trim());
          const timestamp = new Date().toLocaleTimeString();

          lines.forEach(line => {
            const coord = parseCoordinate(line.trim());
            if (coord) {
              setCoordinates(coord);
              log(
                `📍 Coordinates: H=${coord.heading}, Lat=${coord.lat}, Lon=${coord.lon}`,
              );
            }

            // Log raw data
            setBleDataLogs(prev => [
              `[${timestamp}] ${line.trim()}`,
              ...prev.slice(0, 49),
            ]); // Giữ 50 dòng cuối
          });
        });
      } catch (monitorError: any) {
        const monitorErrorMsg = monitorError?.message || 'Unknown';
        const monitorErrorReason = monitorError?.reason || 'No reason';
        log(`❌ Failed to create monitor subscription: ${monitorErrorMsg}`);
        console.error('[DEBUG] Monitor subscription error:', {
          message: monitorErrorMsg,
          reason: monitorErrorReason,
          errorCode: monitorError?.errorCode,
          attErrorCode: monitorError?.attErrorCode,
          error: monitorError,
        });
        throw monitorError;
      }

      monitorSubscriptionRef.current = subscription;
      log('✅ BLE monitoring started');
      console.log('[DEBUG] BLE monitoring subscription created');
    } catch (e: any) {
      const errorMsg = e?.message || 'Unknown error';
      const errorReason = e?.reason || 'No reason provided';
      log(`❌ Failed to start BLE monitoring: ${errorMsg}`);
      console.error('[DEBUG] BLE monitoring error:', {
        message: errorMsg,
        reason: errorReason,
        errorCode: e?.errorCode,
        attErrorCode: e?.attErrorCode,
        error: e,
      });
    }
  };

  // Stop monitoring
  const stopMonitoringBLE = () => {
    if (monitorSubscriptionRef.current) {
      monitorSubscriptionRef.current.remove();
      monitorSubscriptionRef.current = null;
      log('🛑 BLE monitoring stopped');
    }
  };

  // Disconnect BLE
  const disconnectBLE = async () => {
    try {
      stopMonitoringBLE();
      
      const device = bleDeviceRef.current;
      if (device) {
        try {
          const isConnected = await device.isConnected();
          if (isConnected) {
            await device.cancelConnection();
            log('✅ BLE disconnected');
          }
        } catch (e: any) {
          log(`⚠️ Error disconnecting: ${e.message}`);
        }
      }
      
      // Clear message queue khi disconnect
      messageQueueRef.current = [];
      isSendingRef.current = false;
      
      setBleDeviceAndRef(null);
      setIsBleConnected(false);
      log('✅ BLE connection cleared');
    } catch (e: any) {
      log(`❌ BLE disconnect error: ${e.message}`);
      setBleDeviceAndRef(null);
      setIsBleConnected(false);
      messageQueueRef.current = [];
      isSendingRef.current = false;
    }
  };

  // Connect to MQTT Broker
  const connectMQTT = () => {
    // Kiểm tra nếu đã kết nối và đang online
    if (client && isConnected) {
      log('Already connected!');
      return;
    }

    // Nếu đang connecting, không làm gì
    if (isConnectingMQTT) {
      return;
    }

    setIsConnectingMQTT(true);

    // Nếu có client cũ nhưng không connected, cleanup trước
    if (client && !isConnected) {
      log('Cleaning up old connection...');
      try {
        client.end(true); // Force disconnect
      } catch (e) {
        console.error('Error cleaning up old client:', e);
      }
      setClient(null);
    }

    // Generate unique client ID
    const clientId = `emqx_react_native_${Math.random()
      .toString(16)
      .substring(2, 8)}`;
    log(`Connecting to MQTT broker... (Client ID: ${clientId})`);

    // Kiểm tra xem có dùng authentication không
    const useAuth =
      USERNAME && USERNAME.trim() !== '' && PASSWORD && PASSWORD.trim() !== '';
    if (useAuth) {
      log(`URL: ${BROKER_URL}, Username: ${USERNAME}`);
    } else {
      log(
        `URL: ${BROKER_URL}, Authentication: Anonymous (no username/password)`,
      );
    }

    // Chuẩn bị options kết nối
    const connectOptions: mqtt.IClientOptions = {
      clientId,
      reconnectPeriod: 0, // Tắt auto-reconnect để tránh loop
      connectTimeout: 30000, // Tăng timeout lên 30 giây
      keepalive: 60, // Keepalive 60 giây
      clean: true, // Clean session
      protocolVersion: 4, // MQTT 3.1.1
      // WebSocket specific options
      wsOptions: {
        // Có thể cần thêm headers nếu broker yêu cầu
      },
    };

    // Chỉ thêm username/password nếu có giá trị (không phải empty string)
    if (useAuth) {
      connectOptions.username = USERNAME;
      connectOptions.password = PASSWORD;
    }
    // Nếu không có username/password, mqtt.js sẽ kết nối anonymous

    // Connect theo tài liệu EMQX
    const mqttClient = mqtt.connect(BROKER_URL, connectOptions);
    
    // Clear timeout cũ nếu có
    if (mqttTimeoutRef.current) {
      clearTimeout(mqttTimeoutRef.current);
      mqttTimeoutRef.current = null;
    }

    // Timeout safety: Reset loading sau 35 giây nếu vẫn chưa connect
    mqttTimeoutRef.current = setTimeout(() => {
      if (!isConnected) {
        log('⏱️ MQTT connection timeout - resetting loading state');
        setIsConnectingMQTT(false);
        mqttTimeoutRef.current = null;
      }
    }, 35000); // 35 giây (lớn hơn connectTimeout 30s một chút)

    // Event: WebSocket connection opened (trước khi MQTT connect)
    // @ts-ignore - stream có thể có events
    mqttClient.stream?.on?.('connect', () => {
      log('🔗 WebSocket connection established');
    });

    // Event: Connected
    mqttClient.on('connect', async connack => {
      log('✅ MQTT Connected successfully!');
      setIsConnected(true);
      setIsConnectingMQTT(false);
      setClient(mqttClient);

      // Clear timeout khi connect thành công
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }

      // 🔥 SUBSCRIBE NGAY (không auto-connect BLE nữa)
      mqttClient.subscribe(TOPIC, { qos: 0 }, err => {
        if (err) {
          log(`❌ Subscribe failed: ${err.message}`);
        } else {
          log(`✅ Auto subscribed to ${TOPIC}`);
        }
      });
    });

    // Event: Error
    mqttClient.on('error', (error: any) => {
      log(`❌ MQTT Error: ${error.message || error}`);
      log(
        `Error code: ${error.code || 'N/A'}, Error type: ${
          error.type || 'N/A'
        }`,
      );
      if (error.message?.includes('timeout')) {
        log('⏱️ Timeout: Broker không phản hồi CONNACK');
        log(
          '💡 Kiểm tra: URL, port, firewall, hoặc broker có đang chạy không?',
        );
      }
      console.error('MQTT error details:', error);
      setIsConnected(false);
      setIsConnectingMQTT(false);
      
      // Clear timeout khi có lỗi
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }
      
      // Cleanup client khi có lỗi timeout
      if (error.message?.includes('timeout')) {
        setTimeout(() => {
          try {
            mqttClient.end(true);
            setClient(null);
          } catch (e) {
            console.error('Error ending client:', e);
          }
        }, 1000);
      }
    });

    // Event: Offline
    mqttClient.on('offline', () => {
      log('⚠️ MQTT Client went offline');
      setIsConnected(false);
      setIsConnectingMQTT(false);
      
      // Clear timeout
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }
      // Giữ client để có thể reconnect
    });

    // Event: Close
    mqttClient.on('close', () => {
      log('🔌 MQTT Connection closed');
      setIsConnected(false);
      setIsConnectingMQTT(false);
      setClient(null);
      
      // Clear timeout
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }
    });

    // Event: Reconnect
    mqttClient.on('reconnect', () => {
      log('🔄 MQTT Attempting to reconnect...');
      setIsConnectingMQTT(true);
      
      // Set timeout lại khi reconnect
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
      }
      mqttTimeoutRef.current = setTimeout(() => {
        if (!isConnected) {
          log('⏱️ MQTT reconnection timeout - resetting loading state');
          setIsConnectingMQTT(false);
          mqttTimeoutRef.current = null;
        }
      }, 35000);
    });

    // Event: End (client đã kết thúc)
    mqttClient.on('end', () => {
      log('🔚 MQTT Client ended');
      setIsConnected(false);
      setIsConnectingMQTT(false);
      setClient(null);
      
      // Clear timeout
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }
    });

    // Event: Message received
    mqttClient.on('message', async (topic, payload) => {
      console.log('[DEBUG] MQTT message received, topic:', topic);
      const rtcm = new Uint8Array(payload);
      log(`📨 MQTT ${topic}: ${rtcm.length} bytes`);

      const preview = Array.from(rtcm.slice(0, 12))
        .map(b => b.toString(16).padStart(2, '0'))
        .join(' ');

      setReceivedMessages(prev => [
        `[${new Date().toLocaleTimeString()}] ${
          rtcm.length
        } bytes | ${preview} ...`,
        ...prev.slice(0, 9),
      ]);

      // Chỉ gửi data khi BLE đã connected
      if (!isBleConnected) {
        log('⚠️ BLE not connected, skipping RTCM data');
        return;
      }

      // Thêm vào queue để xử lý tuần tự
      messageQueueRef.current.push(rtcm);

      processMessageQueue().catch(e => {
        console.error('[DEBUG] Queue processing error:', e);
      });
    });
  };

  // Subscribe to topic
  const subscribe = () => {
    if (!client || !isConnected) {
      log('❌ Not connected! Connect first.');
      return;
    }

    log(`Subscribing to topic: ${TOPIC}`);
    client.subscribe(TOPIC, { qos: 0 }, error => {
      if (error) {
        log(`❌ Failed to subscribe: ${error.message}`);
        console.error('Subscribe error:', error);
      } else {
        log(`✅ Subscribed to topic: ${TOPIC}`);
      }
    });
  };

  // Unsubscribe from topic
  const unsubscribe = () => {
    if (!client || !isConnected) {
      log('❌ Not connected!');
      return;
    }

    log(`Unsubscribing from topic: ${TOPIC}`);
    client.unsubscribe(TOPIC, {}, error => {
      if (error) {
        log(`❌ Failed to unsubscribe: ${error.message}`);
      } else {
        log(`✅ Unsubscribed from topic: ${TOPIC}`);
      }
    });
  };

  // Publish message (test)
  const publish = () => {
    if (!client || !isConnected) {
      log('❌ Not connected!');
      return;
    }

    const testMessage = `Test message ${new Date().toLocaleTimeString()}`;
    log(`Publishing to ${TOPIC}: ${testMessage}`);

    client.publish(TOPIC, testMessage, { qos: 0 }, error => {
      if (error) {
        log(`❌ Failed to publish: ${error.message}`);
      } else {
        log(`✅ Message published to ${TOPIC}`);
      }
    });
  };

  // Disconnect from MQTT Broker
  const disconnect = () => {
    if (!client) {
      log('❌ Not connected!');
      return;
    }

    log('Disconnecting from MQTT broker...');
    client.end();
    setClient(null);
    setIsConnected(false);
    log('✅ Disconnected');
  };

  // Đồng bộ ref với state (phòng trường hợp có chỗ nào đó set state trực tiếp)
  useEffect(() => {
    bleDeviceRef.current = bleDevice;
    console.log(
      '[DEBUG] bleDeviceRef synced with state, device:',
      bleDevice ? 'exists' : 'null',
    );
  }, [bleDevice]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (client) {
        client.end();
      }
      stopMonitoringBLE();
      
      // Clear MQTT timeout
      if (mqttTimeoutRef.current) {
        clearTimeout(mqttTimeoutRef.current);
        mqttTimeoutRef.current = null;
      }
    };
  }, [client]);

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.title}>MQTT RTK App</Text>
        <Text style={styles.subtitle}>Broker: {BROKER_URL}</Text>
        <View style={styles.statusContainer}>
          <Text style={[styles.statusBadge, isConnected && styles.statusConnected]}>
            MQTT: {isConnected ? '✅ Connected' : '❌ Disconnected'}
          </Text>
          <Text style={[styles.statusBadge, isBleConnected && styles.statusConnected]}>
            BLE: {isBleConnected ? '✅ Connected' : '❌ Disconnected'}
          </Text>
        </View>
      </View>

      {/* Main Content with ScrollView */}
      <ScrollView 
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={true}
      >
        {/* MQTT Connection Section */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>🔌 MQTT Connection</Text>
          <View style={styles.buttonRow}>
            <TouchableOpacity
              style={[
                styles.customButton,
                (isConnected || isConnectingMQTT) && styles.buttonDisabled
              ]}
              onPress={connectMQTT}
              disabled={isConnected || isConnectingMQTT}
            >
              {isConnectingMQTT ? (
                <View style={styles.buttonContent}>
                  <ActivityIndicator size="small" color="#fff" style={styles.buttonLoader} />
                  <Text style={styles.buttonText}>Connecting...</Text>
                </View>
              ) : (
                <Text style={styles.buttonText}>
                  {isConnected ? 'MQTT Connected' : 'Connect MQTT'}
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.customButton,
                styles.buttonSecondary,
                (!isConnected || isConnectingMQTT) && styles.buttonDisabled
              ]}
              onPress={disconnect}
              disabled={!isConnected || isConnectingMQTT}
            >
              <Text style={[styles.buttonText, styles.buttonSecondaryText]}>Disconnect MQTT</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* BLE Connection Section */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>📡 BLE Connection</Text>
          <View style={styles.buttonRow}>
            <TouchableOpacity
              style={[
                styles.customButton,
                (isBleConnected || isConnectingBLE) && styles.buttonDisabled
              ]}
              onPress={() => {
                setIsConnectingBLE(true);
                connectBLE()
                  .then(() => {
                    log('✅ BLE connection successful');
                    setIsConnectingBLE(false);
                  })
                  .catch(e => {
                    log(`❌ BLE connection failed: ${e.message}`);
                    setIsConnectingBLE(false);
                  });
              }}
              disabled={isBleConnected || isConnectingBLE}
            >
              {isConnectingBLE ? (
                <View style={styles.buttonContent}>
                  <ActivityIndicator size="small" color="#fff" style={styles.buttonLoader} />
                  <Text style={styles.buttonText}>Connecting...</Text>
                </View>
              ) : (
                <Text style={styles.buttonText}>
                  {isBleConnected ? 'BLE Connected' : 'Connect BLE'}
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.customButton,
                styles.buttonSecondary,
                (!isBleConnected || isConnectingBLE) && styles.buttonDisabled
              ]}
              onPress={disconnectBLE}
              disabled={!isBleConnected || isConnectingBLE}
            >
              <Text style={[styles.buttonText, styles.buttonSecondaryText]}>Disconnect BLE</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Coordinates Display */}
        {coordinates && (
          <View style={styles.coordinatesContainer}>
            <Text style={styles.coordinatesTitle}>📍 Current Coordinates</Text>
            <View style={styles.coordinatesContent}>
              <Text style={styles.coordinatesText}>
                <Text style={styles.coordinatesLabel}>Heading:</Text> {coordinates.heading.toFixed(6)}
              </Text>
              <Text style={styles.coordinatesText}>
                <Text style={styles.coordinatesLabel}>Latitude:</Text> {coordinates.lat.toFixed(6)}
              </Text>
              <Text style={styles.coordinatesText}>
                <Text style={styles.coordinatesLabel}>Longitude:</Text> {coordinates.lon.toFixed(6)}
              </Text>
            </View>
          </View>
        )}

        {/* BLE Data Logs */}
        {bleDataLogs.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>📊 BLE Data Logs ({bleDataLogs.length})</Text>
            <ScrollView 
              style={styles.bleDataContainer}
              nestedScrollEnabled={true}
              showsVerticalScrollIndicator={true}
            >
              {bleDataLogs.map((log, i) => (
                <Text key={i} style={styles.bleDataText}>
                  {log}
                </Text>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Received Messages */}
        {receivedMessages.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>📨 Received Messages ({receivedMessages.length})</Text>
            <ScrollView 
              style={styles.messageContainer}
              nestedScrollEnabled={true}
              showsVerticalScrollIndicator={true}
            >
              {receivedMessages.map((msg, i) => (
                <Text key={i} style={styles.messageText}>
                  {msg}
                </Text>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Logs Section */}
        {logs.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>📝 System Logs ({logs.length})</Text>
            <ScrollView 
              style={styles.logContainer}
              nestedScrollEnabled={true}
              showsVerticalScrollIndicator={true}
            >
              {logs.map((log, i) => (
                <Text key={i} style={styles.logText}>
                  {log}
                </Text>
              ))}
            </ScrollView>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f7fa',
  },
  header: {
    backgroundColor: '#fff',
    paddingTop: 50,
    paddingBottom: 15,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  title: {
    fontSize: 26,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
    color: '#1a1a1a',
  },
  subtitle: {
    fontSize: 13,
    color: '#666',
    marginBottom: 12,
    textAlign: 'center',
  },
  statusContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
    marginTop: 5,
  },
  statusBadge: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: '#fee',
    color: '#c33',
    overflow: 'hidden',
  },
  statusConnected: {
    backgroundColor: '#efe',
    color: '#3c3',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 30,
  },
  section: {
    backgroundColor: '#fff',
    padding: 16,
    borderRadius: 12,
    marginBottom: 15,
    borderWidth: 1,
    borderColor: '#e0e0e0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 2,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: 'bold',
    marginBottom: 12,
    color: '#1a1a1a',
  },
  buttonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 5,
  },
  customButton: {
    flex: 1,
    backgroundColor: '#007AFF',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
  buttonSecondary: {
    backgroundColor: '#ff3b30',
  },
  buttonDisabled: {
    backgroundColor: '#c7c7cc',
    opacity: 0.6,
  },
  buttonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonLoader: {
    marginRight: 4,
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  buttonSecondaryText: {
    color: '#fff',
  },
  coordinatesContainer: {
    backgroundColor: '#fff9e6',
    padding: 16,
    borderRadius: 12,
    marginBottom: 15,
    borderWidth: 2,
    borderColor: '#ffc107',
    shadowColor: '#ffc107',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  coordinatesTitle: {
    fontSize: 17,
    fontWeight: 'bold',
    marginBottom: 12,
    color: '#856404',
  },
  coordinatesContent: {
    gap: 8,
  },
  coordinatesText: {
    fontSize: 14,
    fontFamily: 'monospace',
    color: '#856404',
    lineHeight: 20,
  },
  coordinatesLabel: {
    fontWeight: '600',
    color: '#6c5500',
  },
  logContainer: {
    maxHeight: 250,
    backgroundColor: '#f8f9fa',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e0e0e0',
  },
  logText: {
    fontSize: 11,
    fontFamily: 'monospace',
    marginBottom: 4,
    color: '#333',
    lineHeight: 16,
  },
  messageContainer: {
    maxHeight: 200,
    backgroundColor: '#e8f5e9',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#c8e6c9',
  },
  messageText: {
    fontSize: 11,
    fontFamily: 'monospace',
    marginBottom: 4,
    color: '#2e7d32',
    lineHeight: 16,
  },
  bleDataContainer: {
    maxHeight: 200,
    backgroundColor: '#e3f2fd',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#90caf9',
  },
  bleDataText: {
    fontSize: 11,
    fontFamily: 'monospace',
    marginBottom: 4,
    color: '#0d47a1',
    lineHeight: 16,
  },
});
