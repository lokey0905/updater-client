import { WebUsbFastbootTransport } from './WebUsbFastbootTransport'

export class FastbootReconnectService {
  private readonly transport: WebUsbFastbootTransport

  constructor(transport: WebUsbFastbootTransport) {
    this.transport = transport
  }

  waitForDisconnect(): Promise<void> {
    return this.transport.waitForDisconnect()
  }

  /** Must be called from a fresh user gesture because Android WebUSB reconnect may reprompt. */
  reconnect(): Promise<void> {
    return this.transport.connect()
  }
}
