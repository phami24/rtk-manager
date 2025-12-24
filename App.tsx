import React, { useState, useEffect, useRef } from 'react';
import { View, Text, ScrollView, StyleSheet, ActivityIndicator, TouchableOpacity, TextInput } from 'react-native';
import { RTKManager } from './src/RTKManager';
import type { RTKConfig, RTKEventHandlers, Coordinates } from './src/RTKManager';

// ⚙️ Cấu hình EMQX MQTT Broker
const DEFAULT_IP = '192.168.1.3';
const PORT = '8083';
const USERNAME: string = 'minh';
const PASSWORD: string = 'a12345678';
const TOPIC = 'rtk/rtcm3';

export default function App() {
  const [logs, setLogs] = useState<string[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [isConnectingMQTT, setIsConnectingMQTT] = useState(false);
  const [receivedMessages, setReceivedMessages] = useState<string[]>([]);
  const [isBleConnected, setIsBleConnected] = useState(false);
  const [isConnectingBLE, setIsConnectingBLE] = useState(false);
  const [coordinates, setCoordinates] = useState<Coordinates | null>(null);
  const [bleDataLogs, setBleDataLogs] = useState<string[]>([]);
  const [brokerIP, setBrokerIP] = useState<string>(DEFAULT_IP);
  
  const rtkManagerRef = useRef<RTKManager | null>(null);
  const isFirstMount = useRef(true);

  // Build broker URL from IP
  const getBrokerUrl = (ip: string) => {
    return `ws://${ip}:${PORT}/mqtt`;
  };

  const log = (msg: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setLogs(prev => [`${timestamp} ${msg}`, ...prev]);
    console.log(`[${timestamp}] ${msg}`);
  };

  // Initialize RTKManager
  useEffect(() => {
    // Disconnect if already connected before reinitializing (skip on first mount)
    if (!isFirstMount.current && rtkManagerRef.current && isConnected) {
      rtkManagerRef.current.disconnectMQTT();
    }
    isFirstMount.current = false;

    const config: RTKConfig = {
      brokerUrl: getBrokerUrl(brokerIP),
      username: USERNAME,
      password: PASSWORD,
      topic: TOPIC,
      bleDeviceName: 'AgriBeacon RTK',
      scanTimeout: 30000,
    };

    const handlers: RTKEventHandlers = {
      onLog: (message: string) => {
        log(message);
      },
      onMQTTConnected: () => {
        setIsConnected(true);
        setIsConnectingMQTT(false);
        console.log('✅ MQTT Connected');
      },
      onMQTTDisconnected: () => {
        setIsConnected(false);
        setIsConnectingMQTT(false);
        console.log('🔌 MQTT Disconnected');
      },
      onMQTTError: (error: Error) => {
        setIsConnected(false);
        setIsConnectingMQTT(false);
        console.error(`❌ MQTT Error: ${error.message}`);
      },
      onMQTTMessage: (topic: string, payload: Uint8Array) => {
        // Bỏ log để giảm lag - chỉ log trong console
        console.log(`📨 MQTT Message received: ${payload.length} bytes`);
        
        // Gửi data lên BLE nếu đã kết nối
        if (rtkManagerRef.current) {
          const status = rtkManagerRef.current.getStatus();
          if (status.isBLEConnected) {
            rtkManagerRef.current.sendDataToBLE(payload).catch((e: any) => {
              console.error(`❌ Failed to send data to BLE: ${e.message}`);
            });
          }
        }
      },
      onBLEConnected: () => {
        setIsBleConnected(true);
        setIsConnectingBLE(false);
        console.log('✅ BLE Connected');
      },
      onBLEDisconnected: () => {
        setIsBleConnected(false);
        console.log('🔌 BLE Disconnected');
      },
      onBLEError: (error: Error) => {
        setIsBleConnected(false);
        setIsConnectingBLE(false);
        console.error(`❌ BLE Error: ${error.message}`);
      },
      onCoordinates: (coord: Coordinates) => {
        setCoordinates(coord);
      },
      onBLEData: (data: string) => {
        // Bỏ log để giảm lag - chỉ log trong console
        console.log('[BLE Data]', data);
      },
    };

    // Cleanup old manager if exists
    if (rtkManagerRef.current) {
      rtkManagerRef.current.cleanup();
    }

    rtkManagerRef.current = new RTKManager(config, handlers);

    // Cleanup on unmount
    return () => {
      if (rtkManagerRef.current) {
        rtkManagerRef.current.cleanup();
      }
    };
  }, [brokerIP]);

  const connectMQTT = () => {
    if (rtkManagerRef.current) {
      setIsConnectingMQTT(true);
      rtkManagerRef.current.connectMQTT();
    }
  };

  const disconnectMQTT = () => {
    if (rtkManagerRef.current) {
      rtkManagerRef.current.disconnectMQTT();
    }
  };

  const connectBLE = async () => {
    if (rtkManagerRef.current) {
      setIsConnectingBLE(true);
      try {
        await rtkManagerRef.current.connectBLE();
        console.log('✅ BLE connection successful');
      } catch (e: any) {
        console.error(`❌ BLE connection failed: ${e.message}`);
        setIsConnectingBLE(false);
      }
    }
  };

  const disconnectBLE = async () => {
    if (rtkManagerRef.current) {
      await rtkManagerRef.current.disconnectBLE();
    }
  };

  // Get status from RTKManager
  const getStatus = () => {
    if (rtkManagerRef.current) {
      return rtkManagerRef.current.getStatus();
    }
    return {
      isMQTTConnected: false,
      isConnectingMQTT: false,
      isBLEConnected: false,
      isConnectingBLE: false,
    };
  };

  const status = getStatus();

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.title}>MQTT RTK App</Text>
        <Text style={styles.subtitle}>Broker: {getBrokerUrl(brokerIP)}</Text>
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
          
          {/* IP Input */}
          <View style={styles.inputContainer}>
            <Text style={styles.inputLabel}>Broker IP Address:</Text>
            <TextInput
              style={styles.input}
              value={brokerIP}
              onChangeText={setBrokerIP}
              placeholder="192.168.1.3"
              keyboardType="numeric"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!isConnected && !isConnectingMQTT}
            />
          </View>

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
              onPress={disconnectMQTT}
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
              onPress={connectBLE}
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
  inputContainer: {
    marginBottom: 15,
  },
  inputLabel: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 8,
    color: '#333',
  },
  input: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    backgroundColor: '#fff',
    color: '#333',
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
  queueInfo: {
    fontSize: 12,
    color: '#666',
    marginTop: 8,
    textAlign: 'center',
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
