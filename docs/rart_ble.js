// R Art LED Performance — Web Bluetooth shim (BLE transfer, v2.5).
//
// The receiver firmware (firmware/r_art_usb_receiver.ino, v2.5) runs
// a BLE GATT server alongside USB Serial. Device name "R-Art LED".
// The app sends the SAME "RART" frame as USB (magic + LED count +
// length + Ignis payload + CRC16 — see lib/services/usb_protocol.dart)
// as chunked writes to the data characteristic; the board answers
// "OK" / "ERR ..." on the status characteristic (notification).
//
// Web Bluetooth works in Chrome / Edge on desktop and Android.
// iPhone / Safari have NO Web Bluetooth — the app shows the USB
// option there instead (lib/ui/usb_panel.dart).
//
// The Dart side (lib/services/ble_service.dart) calls these functions
// through dart:js_interop. All functions return Promises.

window.rartBle = (() => {
  // MUST match the firmware (firmware/r_art_usb_receiver.ino).
  const SERVICE_UUID = '0724bbfc-25a7-408c-bcbf-218f76c79a3d';
  const DATA_UUID = '9938959a-c099-4571-9e5b-d5b97bf16672';
  const STATUS_UUID = '6ff38568-80f2-458f-bc28-393bfeb2b0fa';

  let device = null;
  let server = null;
  let dataChar = null;
  let statusChar = null;

  // Last status the board sent ("OK" / "ERR ..."). Cleared when a
  // new send starts, so readAck never returns a stale answer.
  let lastStatus = '';
  let ackWaiters = [];

  function isSupported() {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  function resolveAckWaiters(text) {
    const waiters = ackWaiters;
    ackWaiters = [];
    for (const w of waiters) w.resolve(text);
  }

  function rejectAckWaiters(error) {
    const waiters = ackWaiters;
    ackWaiters = [];
    for (const w of waiters) w.reject(error);
  }

  function onStatusChanged(event) {
    const text = new TextDecoder().decode(event.target.value);
    lastStatus = text;
    resolveAckWaiters(text);
  }

  function onDisconnected() {
    device = null;
    server = null;
    dataChar = null;
    statusChar = null;
    rejectAckWaiters(new Error('Device disconnected'));
  }

  async function connect() {
    if (!isSupported()) throw new Error('Web Bluetooth not supported');
    // Stale connection khula reh gaya ho to pehle band karo.
    if (device) {
      await disconnect();
    }
    // The picker only shows devices advertising our service, so the
    // user cannot pick the wrong gadget by mistake.
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }],
    });
    device.addEventListener('gattserverdisconnected', onDisconnected);
    server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    dataChar = await service.getCharacteristic(DATA_UUID);
    statusChar = await service.getCharacteristic(STATUS_UUID);
    await statusChar.startNotifications();
    statusChar.addEventListener(
      'characteristicvaluechanged',
      onStatusChanged,
    );
    return 'OK';
  }

  async function writeBase64(b64, chunkSize) {
    if (!dataChar) throw new Error('Not connected');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // A fresh send gets a fresh answer.
    lastStatus = '';
    let written = 0;
    const size = chunkSize > 0 ? chunkSize : 200;
    for (let i = 0; i < bytes.length; i += size) {
      // Board ne beech mein hi ERR bhej diya ho (jaise galat LED
      // count) to aage bytes bhejne ka faida nahi - ruk jao.
      if (lastStatus.startsWith('ERR')) throw new Error(lastStatus);
      const chunk = bytes.slice(i, i + size);
      // Write without response: faster, and the frame CRC catches
      // any damaged transfer (the board then replies "ERR CRC").
      await dataChar.writeValueWithoutResponse(chunk);
      written += chunk.length;
      // Board ko ring buffer khali karne ka waqt do - bina pause
      // ke bhar jata hai aur bytes gir jate hain.
      await new Promise((r) => setTimeout(r, 5));
    }
    return written;
  }

  async function readAck(timeoutMs) {
    if (!statusChar) throw new Error('Not connected');
    // Status notification write ke doran bhi aa sakti hai.
    if (lastStatus === 'OK') return 'OK';
    if (lastStatus.startsWith('ERR')) throw new Error(lastStatus);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ackWaiters = ackWaiters.filter((w) => w.resolve !== resolve);
        reject(new Error('TIMEOUT'));
      }, timeoutMs);
      ackWaiters.push({
        resolve: (text) => {
          clearTimeout(timer);
          if (text === 'OK') resolve('OK');
          else reject(new Error(text));
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  async function disconnect() {
    try {
      if (statusChar) {
        statusChar.removeEventListener(
          'characteristicvaluechanged',
          onStatusChanged,
        );
      }
    } catch (e) {
      /* already gone */
    }
    try {
      if (device) {
        device.removeEventListener(
          'gattserverdisconnected',
          onDisconnected,
        );
      }
    } catch (e) {
      /* already gone */
    }
    try {
      if (device && device.gatt && device.gatt.connected) {
        await device.gatt.disconnect();
      }
    } catch (e) {
      /* already disconnected */
    }
    rejectAckWaiters(new Error('Disconnected'));
    device = null;
    server = null;
    dataChar = null;
    statusChar = null;
    lastStatus = '';
  }

  return { isSupported, connect, writeBase64, readAck, disconnect };
})();
