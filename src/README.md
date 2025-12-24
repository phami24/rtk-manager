# RTK Manager Library

Thư viện quản lý kết nối MQTT và BLE cho ứng dụng RTK (Real-Time Kinematic) trong React Native.

## Cài đặt

Thư viện này yêu cầu các dependencies sau:

```bash
npm install mqtt react-native-ble-plx buffer
```

## Sử dụng

### Import

```typescript
import { RTKManager, RTKConfig, RTKEventHandlers } from './src';
```

### Khởi tạo

```typescript
const config: RTKConfig = {
  brokerUrl: 'ws://your-broker:8083/mqtt',
  username: 'your-username', // Optional
  password: 'your-password', // Optional
  topic: 'rtk/rtcm3',
  bleDeviceName: 'AgriBeacon RTK', // Optional, default: 'AgriBeacon RTK'
  serviceUuid: '6E400001-B5A3-F393-E0A9-E50E24DCCA9E', // Optional
  txCharacteristicUuid: '6E400002-B5A3-F393-E0A9-E50E24DCCA9E', // Optional
  rxCharacteristicUuid: '6E400003-B5A3-F393-E0A9-E50E24DCCA9E', // Optional
  chunkSize: 120, // Optional, default: 120
  scanTimeout: 30000, // Optional, default: 30000ms
};

const rtkManager = new RTKManager(config);
```

### Event Handlers

```typescript
const handlers: RTKEventHandlers = {
  onLog: (message: string) => {
    console.log(message);
  },
  onMQTTConnected: () => {
    console.log('MQTT Connected');
  },
  onMQTTDisconnected: () => {
    console.log('MQTT Disconnected');
  },
  onMQTTError: (error: Error) => {
    console.error('MQTT Error:', error);
  },
  onMQTTMessage: (topic: string, payload: Uint8Array) => {
    console.log(`Received message on ${topic}: ${payload.length} bytes`);
  },
  onBLEConnected: (device: Device) => {
    console.log('BLE Connected:', device.id);
  },
  onBLEDisconnected: () => {
    console.log('BLE Disconnected');
  },
  onBLEError: (error: Error) => {
    console.error('BLE Error:', error);
  },
  onCoordinates: (coordinates: Coordinates) => {
    console.log('Coordinates:', coordinates);
  },
  onBLEData: (data: string) => {
    console.log('BLE Data:', data);
  },
};

rtkManager.setHandlers(handlers);
```

### Kết nối MQTT

```typescript
rtkManager.connectMQTT();
```

### Kết nối BLE

```typescript
try {
  await rtkManager.connectBLE();
} catch (error) {
  console.error('Failed to connect BLE:', error);
}
```

### Ngắt kết nối

```typescript
// Disconnect MQTT
rtkManager.disconnectMQTT();

// Disconnect BLE
await rtkManager.disconnectBLE();
```

### Subscribe/Unsubscribe MQTT

```typescript
// Subscribe to default topic
rtkManager.subscribe();

// Subscribe to custom topic
rtkManager.subscribe('custom/topic');

// Unsubscribe
rtkManager.unsubscribe();
```

### Publish MQTT

```typescript
// Publish string message
rtkManager.publish('topic', 'Hello World');

// Publish binary data
const data = new Uint8Array([0x01, 0x02, 0x03]);
rtkManager.publish('topic', data, 0); // qos: 0, 1, or 2
```

### Lấy trạng thái

```typescript
const status = rtkManager.getStatus();
console.log(status);
// {
//   isMQTTConnected: boolean,
//   isConnectingMQTT: boolean,
//   isBLEConnected: boolean,
//   isConnectingBLE: boolean,
//   queueLength: number
// }
```

### Cleanup

```typescript
// Cleanup khi component unmount
await rtkManager.cleanup();
```

## Ví dụ đầy đủ

Xem file `src/example.tsx` để xem ví dụ sử dụng đầy đủ trong React Native component.

## API Reference

### RTKConfig

| Property | Type | Required | Default | Description |
|----------|------|----------|---------|-------------|
| brokerUrl | string | Yes | - | MQTT broker WebSocket URL |
| username | string | No | '' | MQTT username |
| password | string | No | '' | MQTT password |
| topic | string | Yes | - | MQTT topic to subscribe |
| bleDeviceName | string | No | 'AgriBeacon RTK' | BLE device name to scan |
| serviceUuid | string | No | NORDIC_UART_SERVICE | BLE service UUID |
| txCharacteristicUuid | string | No | NORDIC_TX_UUID | BLE TX characteristic UUID |
| rxCharacteristicUuid | string | No | NORDIC_RX_UUID | BLE RX characteristic UUID |
| chunkSize | number | No | 120 | RTCM data chunk size for BLE transmission |
| scanTimeout | number | No | 30000 | BLE scan timeout in milliseconds |

### RTKEventHandlers

Tất cả các handlers đều là optional:

- `onLog?: (message: string) => void` - Log messages
- `onMQTTConnected?: () => void` - MQTT connected
- `onMQTTDisconnected?: () => void` - MQTT disconnected
- `onMQTTError?: (error: Error) => void` - MQTT error
- `onMQTTMessage?: (topic: string, payload: Uint8Array) => void` - MQTT message received
- `onBLEConnected?: (device: Device) => void` - BLE connected
- `onBLEDisconnected?: () => void` - BLE disconnected
- `onBLEError?: (error: Error) => void` - BLE error
- `onCoordinates?: (coordinates: Coordinates) => void` - GPS coordinates received
- `onBLEData?: (data: string) => void` - Raw BLE data received

### Coordinates

```typescript
interface Coordinates {
  heading: number;
  lat: number;
  lon: number;
}
```

## Lưu ý

1. Thư viện tự động xử lý việc gửi RTCM data từ MQTT đến BLE khi cả hai đã kết nối
2. RTCM data được queue và gửi tuần tự để tránh overflow
3. BLE permissions sẽ được tự động request trên Android
4. Thư viện sử dụng Nordic UART Service (NUS) mặc định

