import { soundDevice } from './io-sound.js'
import { inputDevices } from './io-input.js'
import { serialDevice } from './io-serial.js'

/**
 * Attach io.plugins after the terminal consoles and call io.close() when
 * the VM stops. The target canvas owns keyboard focus, relative mouse
 * movement and up to ten simultaneous absolute touch contacts.
 *
 * Sound, microphone capture and Web Serial start disabled. Call enableAudio,
 * enableMicrophone or connectSerial from explicit UI actions. Microphone
 * input is mono (duplicated for stereo). Without permission the guest can
 * still use /dev/dsp and ALSA, receiving silence. Browser autoplay policy
 * and background tab throttling affect timing.
 *
 * connectSerial({baudRate}) selects a Web Serial port at 115200 baud by
 * default. The last HVC tty, /dev/hvc9 with all nine shell tabs, carries
 * the data. Keep the device open and use stty raw -echo for binary framing.
 * Termios settings act on the Linux tty. Host baud rate is set at connect.
 * No bytes are replayed across connections. requestPort is a test hook.
 */
export function browserIO({ target, requestPort, onSerialChange } = {}) {
  const sound = soundDevice()
  const input = inputDevices(target)
  const serial = serialDevice({ requestPort, onSerialChange })
  return {
    plugins: [sound.device, ...input.plugins, serial.device],
    stats: sound.stats,
    enableAudio: sound.enableAudio,
    disableAudio: sound.disableAudio,
    enableMicrophone: sound.enableMicrophone,
    disableMicrophone: sound.disableMicrophone,
    connectSerial: serial.connectSerial,
    disconnectSerial: serial.disconnectSerial,
    get serialConnected() {
      return serial.connected
    },
    close() {
      input.close()
      sound.close()
      void serial.close()
    },
  }
}
