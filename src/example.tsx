/**
 * Example usage of RTKManager library
 * 
 * This file demonstrates how to use RTKManager in a React Native app
 */

import React, { useEffect, useState } from 'react';
import { View, Text, Button } from 'react-native';
import { RTKManager, RTKConfig, RTKEventHandlers, Coordinates } from './index';

// Example configuration
const config: RTKConfig = {
  brokerUrl: 'ws://172.20.10.3:8083/mqtt',
  username: 'minh',
  password: 'a12345678',
  topic: 'rtk/rtcm3',
  bleDeviceName: 'AgriBeacon RTK',
  scanTimeout: 30000,
};

export default function ExampleApp() {
  const [rtkManager] = useState(() => new RTKManager(config));
  const [isMQTTConnected, setIsMQTTConnected] = useState(false);
  const [isBLEConnected, setIsBLEConnected] = useState(false);
  const [coordinates, setCoordinates] = useState<Coordinates | null>(null);
  const [logs, setLogs] = useState<string[]>([]);

  useEffect(() => {
    // Set up event handlers
    const handlers: RTKEventHandlers = {
      onLog: (message: string) => {
        console.log(message);
        setLogs(prev => [message, ...prev.slice(0, 49)]);
      },
      onMQTTConnected: () => {
        setIsMQTTConnected(true);
      },
      onMQTTDisconnected: () => {
        setIsMQTTConnected(false);
      },
      onMQTTError: (error: Error) => {
        console.error('MQTT Error:', error);
      },
      onMQTTMessage: (topic: string, payload: Uint8Array) => {
        console.log(`Received message on ${topic}: ${payload.length} bytes`);
      },
      onBLEConnected: (device) => {
        setIsBLEConnected(true);
        console.log('BLE Connected:', device.id);
      },
      onBLEDisconnected: () => {
        setIsBLEConnected(false);
      },
      onBLEError: (error: Error) => {
        console.error('BLE Error:', error);
      },
      onCoordinates: (coord: Coordinates) => {
        setCoordinates(coord);
      },
      onBLEData: (data: string) => {
        console.log('BLE Data:', data);
      },
    };

    rtkManager.setHandlers(handlers);

    // Cleanup on unmount
    return () => {
      rtkManager.cleanup();
    };
  }, [rtkManager]);

  const handleConnectMQTT = () => {
    rtkManager.connectMQTT();
  };

  const handleDisconnectMQTT = () => {
    rtkManager.disconnectMQTT();
  };

  const handleConnectBLE = async () => {
    try {
      await rtkManager.connectBLE();
    } catch (error) {
      console.error('Failed to connect BLE:', error);
    }
  };

  const handleDisconnectBLE = async () => {
    await rtkManager.disconnectBLE();
  };

  const status = rtkManager.getStatus();

  return (
    <View style={{ padding: 20 }}>
      <Text style={{ fontSize: 24, fontWeight: 'bold', marginBottom: 20 }}>
        RTK Manager Example
      </Text>

      <View style={{ marginBottom: 20 }}>
        <Text style={{ fontSize: 18, marginBottom: 10 }}>MQTT Status</Text>
        <Text>Connected: {isMQTTConnected ? 'Yes' : 'No'}</Text>
        <Text>Connecting: {status.isConnectingMQTT ? 'Yes' : 'No'}</Text>
        <Button
          title={isMQTTConnected ? 'Disconnect MQTT' : 'Connect MQTT'}
          onPress={isMQTTConnected ? handleDisconnectMQTT : handleConnectMQTT}
        />
      </View>

      <View style={{ marginBottom: 20 }}>
        <Text style={{ fontSize: 18, marginBottom: 10 }}>BLE Status</Text>
        <Text>Connected: {isBLEConnected ? 'Yes' : 'No'}</Text>
        <Text>Connecting: {status.isConnectingBLE ? 'Yes' : 'No'}</Text>
        <Text>Queue Length: {status.queueLength}</Text>
        <Button
          title={isBLEConnected ? 'Disconnect BLE' : 'Connect BLE'}
          onPress={isBLEConnected ? handleDisconnectBLE : handleConnectBLE}
        />
      </View>

      {coordinates && (
        <View style={{ marginBottom: 20 }}>
          <Text style={{ fontSize: 18, marginBottom: 10 }}>Coordinates</Text>
          <Text>Heading: {coordinates.heading.toFixed(6)}</Text>
          <Text>Latitude: {coordinates.lat.toFixed(6)}</Text>
          <Text>Longitude: {coordinates.lon.toFixed(6)}</Text>
        </View>
      )}

      <View style={{ marginTop: 20 }}>
        <Text style={{ fontSize: 18, marginBottom: 10 }}>Logs</Text>
        {logs.slice(0, 10).map((log, i) => (
          <Text key={i} style={{ fontSize: 10, marginBottom: 2 }}>
            {log}
          </Text>
        ))}
      </View>
    </View>
  );
}

