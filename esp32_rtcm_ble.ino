#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define SERVICE_UUID "12345678-1234-1234-1234-1234567890ab"
#define CHAR_UUID    "abcdefab-1234-5678-1234-abcdefabcdef"

class ServerCallbacks: public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) {
    Serial.println("\n========================================");
    Serial.println("🔗 CLIENT CONNECTED!");
    Serial.println("   Connected devices: " + String(pServer->getConnectedCount()));
    Serial.println("========================================\n");
    Serial.flush();
  }

  void onDisconnect(BLEServer* pServer) {
    Serial.println("\n========================================");
    Serial.println("🔌 CLIENT DISCONNECTED");
    Serial.println("   Restarting advertising...");
    Serial.println("========================================\n");
    Serial.flush();
    BLEDevice::startAdvertising(); // Restart advertising
    Serial.println("✅ Advertising restarted");
    Serial.flush();
  }
};

class RTCMCallback : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    Serial.println("\n=== onWrite CALLED ===");
    Serial.flush();
    
    size_t len = pCharacteristic->getLength();
    const uint8_t* data = pCharacteristic->getData();

    Serial.printf("Length: %u, Data pointer: %p\n", (unsigned int)len, data);
    Serial.flush();

    if (len == 0 || data == nullptr) {
      Serial.println("⚠️ Empty data");
      Serial.flush();
      return;
    }

    // Log số bytes nhận được
    Serial.printf("📦 Received: %u bytes\n", (unsigned int)len);
    Serial.flush();

    // Log toàn bộ data dạng hex
    Serial.print("Data (hex): ");
    for (size_t i = 0; i < len; i++) {
      Serial.printf("%02X ", data[i]);
    }
    Serial.println();
    Serial.flush();

    // Log data dạng ASCII (nếu có thể)
    Serial.print("Data (ASCII): ");
    for (size_t i = 0; i < len; i++) {
      if (data[i] >= 32 && data[i] < 127) {
        Serial.print((char)data[i]);
      } else {
        Serial.print(".");
      }
    }
    Serial.println();
    Serial.println("=== onWrite END ===");
    Serial.flush();
  }
};

void setup() {
  Serial.begin(115200);
  Serial2.begin(115200); // GNSS UART
  delay(1000);

  Serial.println("\n\n========================================");
  Serial.println("🚀 Starting ESP32 BLE...");
  Serial.println("========================================");
  Serial.flush();
  delay(100);
  
  Serial.print("Device name: ESP32_RTK_COMBO\n");
  Serial.print("Service UUID: ");
  Serial.println(SERVICE_UUID);
  Serial.print("Characteristic UUID: ");
  Serial.println(CHAR_UUID);
  Serial.flush();
  delay(100);
  
  BLEDevice::init("ESP32_RTK_COMBO");
  Serial.println("✅ BLEDevice initialized");
  Serial.flush();
  delay(100);
  
  // Set MTU to 247 để support payload lớn hơn
  BLEDevice::setMTU(247);
  Serial.println("✅ MTU set to 247");
  Serial.flush();
  delay(100);

  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService *service = server->createService(SERVICE_UUID);

  // PROPERTY_WRITE | PROPERTY_WRITE_NR để support cả writeWithResponse và writeWithoutResponse
  BLECharacteristic *characteristic = service->createCharacteristic(
    CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE |
    BLECharacteristic::PROPERTY_WRITE_NR
  );
  Serial.println("✅ Characteristic created with WRITE | WRITE_NR");
  Serial.flush();

  characteristic->setCallbacks(new RTCMCallback());
  characteristic->addDescriptor(new BLE2902());
  Serial.println("✅ Callbacks and descriptor set");
  Serial.flush();

  service->start();
  Serial.println("✅ Service started");
  Serial.flush();

  BLEAdvertising *advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE_UUID);
  
  // Thêm scan response để đảm bảo service UUID được advertise
  advertising->setScanResponse(true);
  advertising->setMinPreferred(0x06);  // functions that help with iPhone connections issue
  advertising->setMinPreferred(0x12);
  
  Serial.print("✅ Advertising configured with Service UUID: ");
  Serial.println(SERVICE_UUID);
  Serial.flush();
  delay(100);
  
  advertising->start();
  Serial.println("✅ Advertising STARTED");
  Serial.flush();
  delay(100);

  Serial.println("\n========================================");
  Serial.println("✅ ESP32 BLE RTCM ready");
  Serial.println("   Waiting for connection...");
  Serial.println("   Service UUID: " + String(SERVICE_UUID));
  Serial.println("   Characteristic UUID: " + String(CHAR_UUID));
  Serial.println("========================================\n");
  Serial.flush();
}

unsigned long lastHeartbeat = 0;

void loop() {
  // Heartbeat mỗi 10 giây
  if (millis() - lastHeartbeat > 10000) {
    Serial.println("💓 ESP32 alive");
    Serial.flush();
    lastHeartbeat = millis();
  }
  delay(100);
}

