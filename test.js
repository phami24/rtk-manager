// npm install mqtt
const mqtt = require('mqtt')

// ===== CẤU HÌNH =====
const BROKER_URL = 'ws://192.168.1.3:8083/mqtt'
// const BROKER_URL = 'wss://103.82.22.78:8084/mqtt'

const USERNAME = 'minh'
const PASSWORD = 'a12345678'
const TOPIC = 'rtk/rtcm3'

// ===== CLIENT ID =====
const clientId = 'node_ws_test_' + Math.random().toString(16).slice(2, 8)

console.log('Connecting to:', BROKER_URL)
console.log('Client ID:', clientId)

// ===== CONNECT =====
const client = mqtt.connect(BROKER_URL, {
  clientId,
  username: USERNAME || undefined,
  password: PASSWORD || undefined,
  clean: true,
  keepalive: 60,
  connectTimeout: 30_000,
  reconnectPeriod: 5000,
})

// ===== EVENTS =====
client.on('connect', () => {
  console.log('✅ MQTT connected')

  client.subscribe(TOPIC, { qos: 0 }, err => {
    if (err) {
      console.error('❌ Subscribe error:', err.message)
    } else {
      console.log('📡 Subscribed to:', TOPIC)
    }
  })
})

client.on('message', (topic, payload) => {
  console.log(
    `📨 Message on ${topic}: ${payload.length} bytes`
  )

  // RTCM là binary → KHÔNG toString()
  const rtcm = new Uint8Array(payload)
  console.log('RTCM bytes:', rtcm.slice(0, 10), '...')
})

client.on('error', err => {
  console.error('❌ MQTT error:', err.message)
})

client.on('close', () => {
  console.log('🔌 Connection closed')
})

client.on('offline', () => {
  console.log('⚠️ Client offline')
})

client.on('reconnect', () => {
  console.log('🔄 Reconnecting...')
})

// ===== TEST PUBLISH (sau 5s) =====
setTimeout(() => {
  const msg = Buffer.from('hello mqtt ws test')
  console.log('📤 Publishing test message')

  client.publish(TOPIC, msg, { qos: 0 }, err => {
    if (err) console.error('❌ Publish error:', err.message)
    else console.log('✅ Publish OK')
  })
}, 5000)
