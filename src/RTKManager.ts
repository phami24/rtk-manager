import mqtt from 'mqtt';
import { BleManager, Device } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { PermissionsAndroid, Platform } from 'react-native';

// Nordic UART Service (NUS) - UUID CHUẨN
export const NORDIC_UART_SERVICE = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';

// Characteristic để NHẬN từ ESP32 → App (Notify)
export const NORDIC_RX_UUID = '6E400003-B5A3-F393-E0A9-E50E24DCCA9E';

// Characteristic để GỬI từ App → ESP32 (Write)
export const NORDIC_TX_UUID = '6E400002-B5A3-F393-E0A9-E50E24DCCA9E';

export interface RTKConfig {
  brokerUrl: string;
  username?: string;
  password?: string;
  topic: string;
  bleDeviceName?: string;
  serviceUuid?: string;
  txCharacteristicUuid?: string;
  rxCharacteristicUuid?: string;
  chunkSize?: number;
  scanTimeout?: number;
}

export interface Coordinates {
  heading: number;
  lat: number;
  lon: number;
}

export interface RTKEventHandlers {
  onLog?: (message: string) => void;
  onMQTTConnected?: () => void;
  onMQTTDisconnected?: () => void;
  onMQTTError?: (error: Error) => void;
  onMQTTMessage?: (topic: string, payload: Uint8Array) => void;
  onBLEConnected?: (device: Device) => void;
  onBLEDisconnected?: () => void;
  onBLEError?: (error: Error) => void;
  onCoordinates?: (coordinates: Coordinates) => void;
  onBLEData?: (data: string) => void;
}

export class RTKManager {
  private config: Required<RTKConfig>;
  private handlers: RTKEventHandlers = {};
  private bleManager: BleManager;
  
  // MQTT state
  private mqttClient: mqtt.MqttClient | null = null;
  private isMQTTConnected: boolean = false;
  private isConnectingMQTT: boolean = false;
  private mqttTimeout: NodeJS.Timeout | null = null;
  
  // BLE state
  private bleDevice: Device | null = null;
  private isBLEConnected: boolean = false;
  private isConnectingBLE: boolean = false;
  private monitorSubscription: any = null;
  
  // Internal refs
  private isSending: boolean = false;
  private messageQueue: Uint8Array[] = [];

  constructor(config: RTKConfig, handlers?: RTKEventHandlers) {
    this.config = {
      brokerUrl: config.brokerUrl,
      username: config.username || '',
      password: config.password || '',
      topic: config.topic,
      bleDeviceName: config.bleDeviceName || 'AgriBeacon RTK',
      serviceUuid: config.serviceUuid || NORDIC_UART_SERVICE,
      txCharacteristicUuid: config.txCharacteristicUuid || NORDIC_TX_UUID,
      rxCharacteristicUuid: config.rxCharacteristicUuid || NORDIC_RX_UUID,
      chunkSize: config.chunkSize || 120,
      scanTimeout: config.scanTimeout || 30000,
    };
    
    if (handlers) {
      this.handlers = handlers;
    }
    
    this.bleManager = new BleManager();
  }

  // Set event handlers
  setHandlers(handlers: RTKEventHandlers): void {
    this.handlers = { ...this.handlers, ...handlers };
  }

  // Log helper
  private log(message: string): void {
    const timestamp = new Date().toLocaleTimeString();
    const logMessage = `[${timestamp}] ${message}`;
    console.log(logMessage);
    if (this.handlers.onLog) {
      this.handlers.onLog(logMessage);
    }
  }

  // Request BLE permissions
  private async requestBlePermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;

    if (Platform.Version >= 31) {
      const res = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);

      console.log('BLE permission result:', res);

      return (
        res['android.permission.BLUETOOTH_SCAN'] === 'granted' &&
        res['android.permission.BLUETOOTH_CONNECT'] === 'granted'
      );
    }

    // Android <= 11
    const res = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );

    return res === PermissionsAndroid.RESULTS.GRANTED;
  }

  // Set BLE device
  private setBleDevice(device: Device | null): void {
    this.bleDevice = device;
    this.isBLEConnected = device !== null;
    console.log(
      '[DEBUG] setBleDevice called, device:',
      device ? 'exists' : 'null',
    );
  }

  // Connect to BLE device
  async connectBLE(): Promise<Device> {
    return new Promise(async (resolve, reject) => {
      if (this.isConnectingBLE) {
        reject(new Error('BLE connection already in progress'));
        return;
      }

      if (this.isBLEConnected && this.bleDevice) {
        try {
          const isConnected = await this.bleDevice.isConnected();
          if (isConnected) {
            this.log('✅ BLE already connected');
            resolve(this.bleDevice);
            return;
          }
          this.setBleDevice(null);
        } catch (e) {
          this.setBleDevice(null);
        }
      }

      const ok = await this.requestBlePermissions();
      if (!ok) {
        this.log('❌ BLE permission denied');
        reject(new Error('BLE permission denied'));
        return;
      }

      this.isConnectingBLE = true;
      this.log(`🔍 Scanning BLE for ${this.config.bleDeviceName}...`);

      const timeout = setTimeout(() => {
        this.bleManager.stopDeviceScan();
        this.log(`❌ BLE scan timeout - ${this.config.bleDeviceName} not found after ${this.config.scanTimeout / 1000} seconds`);
        this.isConnectingBLE = false;
        reject(new Error(`BLE scan timeout - ${this.config.bleDeviceName} not found`));
      }, this.config.scanTimeout);

      this.bleManager.startDeviceScan(null, null, async (error, device) => {
        if (error) {
          clearTimeout(timeout);
          this.bleManager.stopDeviceScan();
          this.log(`❌ BLE scan error: ${error.message}`);
          this.isConnectingBLE = false;
          reject(error);
          return;
        }

        if (device && device.name === this.config.bleDeviceName) {
          clearTimeout(timeout);
          this.log(`🎯 Found ${this.config.bleDeviceName}`);
          this.bleManager.stopDeviceScan();

          try {
            const isConnected = await device.isConnected();
            let connectedDevice = device;

            if (!isConnected) {
              this.log('🔌 Connecting to device...');
              connectedDevice = await device.connect();
              this.log('✅ Device connected');
            } else {
              this.log('✅ Device already connected, reusing connection');
            }

            await connectedDevice.discoverAllServicesAndCharacteristics();
            this.log('🔍 Discovering services...');

            const services = await connectedDevice.services();
            this.log(`✅ Discovered ${services.length} services`);

            const targetService = services.find(
              s => s.uuid.toLowerCase() === this.config.serviceUuid.toLowerCase(),
            );

            if (!targetService) {
              throw new Error(`Service ${this.config.serviceUuid} not found`);
            }

            this.log(`✅ Found service: ${targetService.uuid}`);

            const characteristics = await targetService.characteristics();

            if (characteristics.length === 0) {
              throw new Error(`No characteristics found for service ${this.config.serviceUuid}`);
            }

            const targetChar = characteristics.find(
              c => c.uuid.toLowerCase() === this.config.txCharacteristicUuid.toLowerCase(),
            );

            if (!targetChar) {
              throw new Error(`Characteristic ${this.config.txCharacteristicUuid} not found`);
            }

            this.log(`✅ Found characteristic: ${this.config.txCharacteristicUuid}`);

            // Request MTU
            try {
              await connectedDevice.requestMTU(247);
              this.log('✅ MTU requested: 247');
            } catch (e: any) {
              this.log(`⚠️ MTU request failed: ${e.message} (continuing anyway)`);
            }

            this.setBleDevice(connectedDevice);
            this.isConnectingBLE = false;

            if (this.handlers.onBLEConnected) {
              this.handlers.onBLEConnected(connectedDevice);
            }

            // Start monitoring RX characteristic
            this.startMonitoringBLE(connectedDevice, services).catch(e => {
              this.log(`⚠️ Failed to start monitoring: ${e.message}`);
            });

            resolve(connectedDevice);
          } catch (e: any) {
            this.isConnectingBLE = false;
            const errorMsg = e.message || 'Unknown error';
            this.log(`❌ BLE connect failed: ${errorMsg}`);

            if (e.message?.includes('already connected')) {
              try {
                this.log('🔄 Device already connected, attempting to reuse...');
                await device.discoverAllServicesAndCharacteristics();
                const services = await device.services();

                try {
                  await device.requestMTU(247);
                  this.log('✅ MTU requested: 247');
                } catch (mtuError: any) {
                  this.log(`⚠️ MTU request failed: ${mtuError.message} (continuing anyway)`);
                }

                this.setBleDevice(device);
                if (this.handlers.onBLEConnected) {
                  this.handlers.onBLEConnected(device);
                }

                this.startMonitoringBLE(device, services).catch(e => {
                  this.log(`⚠️ Failed to start monitoring: ${e.message}`);
                });

                resolve(device);
              } catch (reuseError) {
                this.log('❌ Failed to reuse connection');
                reject(reuseError);
              }
            } else {
              if (this.handlers.onBLEError) {
                this.handlers.onBLEError(e);
              }
              reject(e);
            }
          }
        }
      });
    });
  }

  // Send RTCM data to BLE
  private async sendRTCMToBLE(rtcm: Uint8Array): Promise<void> {
    if (!this.bleDevice || !this.isBLEConnected || this.isSending) return;

    this.isSending = true;

    try {
      const isConnected = await this.bleDevice.isConnected();
      if (!isConnected) {
        this.setBleDevice(null);
        return;
      }

      for (let i = 0; i < rtcm.length; i += this.config.chunkSize) {
        const chunk = rtcm.slice(i, i + this.config.chunkSize);
        const base64 = Buffer.from(chunk).toString('base64');

        await this.bleDevice.writeCharacteristicWithResponseForService(
          this.config.serviceUuid,
          this.config.txCharacteristicUuid,
          base64,
        );

        await new Promise(r => setTimeout(r, 20));
      }

      console.log('✅ RTCM sent safely');
    } catch (e: any) {
      console.error('❌ BLE send error:', e.message);
      this.setBleDevice(null);
      if (this.handlers.onBLEError) {
        this.handlers.onBLEError(e);
      }
    } finally {
      this.isSending = false;
    }
  }

  // Process message queue
  private async processMessageQueue(): Promise<void> {
    if (this.isSending || this.messageQueue.length === 0) {
      return;
    }

    this.isSending = true;

    while (this.messageQueue.length > 0) {
      const rtcm = this.messageQueue.shift();
      if (rtcm) {
        await this.sendRTCMToBLE(rtcm);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }

    this.isSending = false;
  }

  // Start monitoring BLE characteristic
  private async startMonitoringBLE(device: Device, services: any[]): Promise<void> {
    try {
      this.log('📡 Starting BLE monitoring...');

      const targetService = services.find(
        s => s.uuid.toLowerCase() === this.config.serviceUuid.toLowerCase(),
      );

      if (!targetService) {
        throw new Error(`Service ${this.config.serviceUuid} not found`);
      }

      const characteristics = await targetService.characteristics();
      const rxChar = characteristics.find(
        (c: any) => c.uuid.toLowerCase() === this.config.rxCharacteristicUuid.toLowerCase(),
      );

      if (!rxChar) {
        this.log(`⚠️ RX characteristic ${this.config.rxCharacteristicUuid} not found`);
        return;
      }

      this.log(`✅ Found RX characteristic: ${this.config.rxCharacteristicUuid}`);

      const subscription = rxChar.monitor((error: any, characteristic: any) => {
        if (error) {
          this.log(`❌ BLE monitor error: ${error.message}`);
          if (error.message?.includes('disconnected') || error.message?.includes('Device')) {
            this.setBleDevice(null);
            if (this.handlers.onBLEDisconnected) {
              this.handlers.onBLEDisconnected();
            }
            this.log('⚠️ BLE device disconnected');
          }
          return;
        }

        if (!characteristic?.value) {
          return;
        }

        const data = Buffer.from(characteristic.value, 'base64').toString('utf-8');
        console.log('[DEBUG] BLE data received:', data);

        // Parse coordinates
        const parseCoordinate = (line: string): Coordinates | null => {
          const match = line.match(/H:([-\d.]+)\|([-\d.]+)\|([-\d.]+)/);
          if (match) {
            return {
              heading: parseFloat(match[1]),
              lat: parseFloat(match[2]),
              lon: parseFloat(match[3]),
            };
          }
          return null;
        };

        const lines = data.split(/\r?\n/).filter(line => line.trim());

        lines.forEach(line => {
          const coord = parseCoordinate(line.trim());
          if (coord) {
            if (this.handlers.onCoordinates) {
              this.handlers.onCoordinates(coord);
            }
            this.log(`📍 Coordinates: H=${coord.heading}, Lat=${coord.lat}, Lon=${coord.lon}`);
          }

          if (this.handlers.onBLEData) {
            this.handlers.onBLEData(line.trim());
          }
        });
      });

      this.monitorSubscription = subscription;
      this.log('✅ BLE monitoring started');
    } catch (e: any) {
      const errorMsg = e?.message || 'Unknown error';
      this.log(`❌ Failed to start BLE monitoring: ${errorMsg}`);
      if (this.handlers.onBLEError) {
        this.handlers.onBLEError(e);
      }
    }
  }

  // Stop monitoring BLE
  private stopMonitoringBLE(): void {
    if (this.monitorSubscription) {
      this.monitorSubscription.remove();
      this.monitorSubscription = null;
      this.log('🛑 BLE monitoring stopped');
    }
  }

  // Disconnect BLE
  async disconnectBLE(): Promise<void> {
    try {
      this.stopMonitoringBLE();

      if (this.bleDevice) {
        try {
          const isConnected = await this.bleDevice.isConnected();
          if (isConnected) {
            await this.bleDevice.cancelConnection();
            this.log('✅ BLE disconnected');
          }
        } catch (e: any) {
          this.log(`⚠️ Error disconnecting: ${e.message}`);
        }
      }

      this.messageQueue = [];
      this.isSending = false;
      this.setBleDevice(null);

      if (this.handlers.onBLEDisconnected) {
        this.handlers.onBLEDisconnected();
      }

      this.log('✅ BLE connection cleared');
    } catch (e: any) {
      this.log(`❌ BLE disconnect error: ${e.message}`);
      this.setBleDevice(null);
      this.messageQueue = [];
      this.isSending = false;
    }
  }

  // Connect to MQTT
  connectMQTT(): void {
    if (this.mqttClient && this.isMQTTConnected) {
      this.log('Already connected!');
      return;
    }

    if (this.isConnectingMQTT) {
      return;
    }

    this.isConnectingMQTT = true;

    if (this.mqttClient && !this.isMQTTConnected) {
      this.log('Cleaning up old connection...');
      try {
        this.mqttClient.end(true);
      } catch (e) {
        console.error('Error cleaning up old client:', e);
      }
      this.mqttClient = null;
    }

    const clientId = `emqx_react_native_${Math.random()
      .toString(16)
      .substring(2, 8)}`;
    this.log(`Connecting to MQTT broker... (Client ID: ${clientId})`);

    const useAuth =
      this.config.username && this.config.username.trim() !== '' &&
      this.config.password && this.config.password.trim() !== '';

    if (useAuth) {
      this.log(`URL: ${this.config.brokerUrl}, Username: ${this.config.username}`);
    } else {
      this.log(`URL: ${this.config.brokerUrl}, Authentication: Anonymous`);
    }

    const connectOptions: mqtt.IClientOptions = {
      clientId,
      reconnectPeriod: 0,
      connectTimeout: 30000,
      keepalive: 60,
      clean: true,
      protocolVersion: 4,
      wsOptions: {},
    };

    if (useAuth) {
      connectOptions.username = this.config.username;
      connectOptions.password = this.config.password;
    }

    const mqttClient = mqtt.connect(this.config.brokerUrl, connectOptions);

    if (this.mqttTimeout) {
      clearTimeout(this.mqttTimeout);
      this.mqttTimeout = null;
    }

    this.mqttTimeout = setTimeout(() => {
      if (!this.isMQTTConnected) {
        this.log('⏱️ MQTT connection timeout - resetting loading state');
        this.isConnectingMQTT = false;
        this.mqttTimeout = null;
      }
    }, 35000);

    // @ts-ignore
    mqttClient.stream?.on?.('connect', () => {
      this.log('🔗 WebSocket connection established');
    });

    mqttClient.on('connect', async () => {
      this.log('✅ MQTT Connected successfully!');
      this.isMQTTConnected = true;
      this.isConnectingMQTT = false;
      this.mqttClient = mqttClient;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
        this.mqttTimeout = null;
      }

      mqttClient.subscribe(this.config.topic, { qos: 0 }, err => {
        if (err) {
          this.log(`❌ Subscribe failed: ${err.message}`);
        } else {
          this.log(`✅ Auto subscribed to ${this.config.topic}`);
        }
      });

      if (this.handlers.onMQTTConnected) {
        this.handlers.onMQTTConnected();
      }
    });

    mqttClient.on('error', (error: any) => {
      this.log(`❌ MQTT Error: ${error.message || error}`);
      if (error.message?.includes('timeout')) {
        this.log('⏱️ Timeout: Broker không phản hồi CONNACK');
      }
      this.isMQTTConnected = false;
      this.isConnectingMQTT = false;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
        this.mqttTimeout = null;
      }

      if (this.handlers.onMQTTError) {
        this.handlers.onMQTTError(error);
      }

      if (error.message?.includes('timeout')) {
        setTimeout(() => {
          try {
            mqttClient.end(true);
            this.mqttClient = null;
          } catch (e) {
            console.error('Error ending client:', e);
          }
        }, 1000);
      }
    });

    mqttClient.on('offline', () => {
      this.log('⚠️ MQTT Client went offline');
      this.isMQTTConnected = false;
      this.isConnectingMQTT = false;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
        this.mqttTimeout = null;
      }
    });

    mqttClient.on('close', () => {
      this.log('🔌 MQTT Connection closed');
      this.isMQTTConnected = false;
      this.isConnectingMQTT = false;
      this.mqttClient = null;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
        this.mqttTimeout = null;
      }

      if (this.handlers.onMQTTDisconnected) {
        this.handlers.onMQTTDisconnected();
      }
    });

    mqttClient.on('reconnect', () => {
      this.log('🔄 MQTT Attempting to reconnect...');
      this.isConnectingMQTT = true;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
      }
      this.mqttTimeout = setTimeout(() => {
        if (!this.isMQTTConnected) {
          this.log('⏱️ MQTT reconnection timeout - resetting loading state');
          this.isConnectingMQTT = false;
          this.mqttTimeout = null;
        }
      }, 35000);
    });

    mqttClient.on('end', () => {
      this.log('🔚 MQTT Client ended');
      this.isMQTTConnected = false;
      this.isConnectingMQTT = false;
      this.mqttClient = null;

      if (this.mqttTimeout) {
        clearTimeout(this.mqttTimeout);
        this.mqttTimeout = null;
      }
    });

    mqttClient.on('message', async (topic, payload) => {
      const rtcm = new Uint8Array(payload);
      this.log(`📨 MQTT ${topic}: ${rtcm.length} bytes`);

      if (this.handlers.onMQTTMessage) {
        this.handlers.onMQTTMessage(topic, rtcm);
      }

      if (!this.isBLEConnected) {
        this.log('⚠️ BLE not connected, skipping RTCM data');
        return;
      }

      this.messageQueue.push(rtcm);
      this.processMessageQueue().catch(e => {
        console.error('[DEBUG] Queue processing error:', e);
      });
    });
  }

  // Subscribe to topic
  subscribe(topic?: string): void {
    const targetTopic = topic || this.config.topic;
    if (!this.mqttClient || !this.isMQTTConnected) {
      this.log('❌ Not connected! Connect first.');
      return;
    }

    this.log(`Subscribing to topic: ${targetTopic}`);
    this.mqttClient.subscribe(targetTopic, { qos: 0 }, error => {
      if (error) {
        this.log(`❌ Failed to subscribe: ${error.message}`);
      } else {
        this.log(`✅ Subscribed to topic: ${targetTopic}`);
      }
    });
  }

  // Unsubscribe from topic
  unsubscribe(topic?: string): void {
    const targetTopic = topic || this.config.topic;
    if (!this.mqttClient || !this.isMQTTConnected) {
      this.log('❌ Not connected!');
      return;
    }

    this.log(`Unsubscribing from topic: ${targetTopic}`);
    this.mqttClient.unsubscribe(targetTopic, {}, error => {
      if (error) {
        this.log(`❌ Failed to unsubscribe: ${error.message}`);
      } else {
        this.log(`✅ Unsubscribed from topic: ${targetTopic}`);
      }
    });
  }

  // Publish message
  publish(topic: string, message: string | Uint8Array, qos: 0 | 1 | 2 = 0): void {
    if (!this.mqttClient || !this.isMQTTConnected) {
      this.log('❌ Not connected!');
      return;
    }

    this.log(`Publishing to ${topic}`);
    // Convert Uint8Array to Buffer if needed
    const payload = typeof message === 'string' ? message : Buffer.from(message);
    this.mqttClient.publish(topic, payload, { qos }, error => {
      if (error) {
        this.log(`❌ Failed to publish: ${error.message}`);
      } else {
        this.log(`✅ Message published to ${topic}`);
      }
    });
  }

  // Disconnect MQTT
  disconnectMQTT(): void {
    if (!this.mqttClient) {
      this.log('❌ Not connected!');
      return;
    }

    this.log('Disconnecting from MQTT broker...');
    this.mqttClient.end();
    this.mqttClient = null;
    this.isMQTTConnected = false;
    this.log('✅ Disconnected');
  }

  // Get connection status
  getStatus() {
    return {
      isMQTTConnected: this.isMQTTConnected,
      isConnectingMQTT: this.isConnectingMQTT,
      isBLEConnected: this.isBLEConnected,
      isConnectingBLE: this.isConnectingBLE,
      queueLength: this.messageQueue.length,
    };
  }

  // Cleanup
  async cleanup(): Promise<void> {
    if (this.mqttClient) {
      this.mqttClient.end();
      this.mqttClient = null;
    }

    await this.disconnectBLE();

    if (this.mqttTimeout) {
      clearTimeout(this.mqttTimeout);
      this.mqttTimeout = null;
    }

    this.log('✅ Cleanup completed');
  }
}

