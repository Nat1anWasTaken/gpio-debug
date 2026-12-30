# GPIO debug

A web page for poking at a Raspberry Pi's GPIO pins. Pick a pin, give it a mode, and watch it live.

This is my final project for 嵌入式系統實驗(一) (CS111A), taught by 蔡明達 to class 資訊一甲 at
Chung Yuan Christian University (CYCU, 中原大學).

| Mode   | What it does                                                                                     |
| ------ | ------------------------------------------------------------------------------------------------ |
| Input  | Streams every level change, with an optional pull-up or pull-down                                |
| Output | Sets the level, or clocks bytes out as raw bits, most significant first                          |
| PWM    | Sets frequency and duty cycle                                                                    |
| UART   | Sends and receives 8N1 bytes, on one shared pin or with a second pin to receive on, at any rate from 50 to 57600 baud |

On a shared UART pin the line is driven only while sending, then goes back to listening with a
pull-up. The hand-back takes a few milliseconds, so a device that replies instantly needs a
second pin to receive on.

## Run

Needs Node 22 and pigpio.

```sh
npm install && npm run build
sudo cp deploy/gpio-debug.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl start gpio-debug     # http://<pi>:3000
sudo systemctl enable gpio-debug    # also at boot
```

Stopping the service puts every pin it changed back as it was. There is no sign-in: anyone on
the network can drive the pins.

`npm test` checks the UART decoder and the encodings; `npm run check` checks types.

## Layout

- `src/lib/server/pigpio.ts`: pigpiod's socket protocol
- `src/lib/server/hub.ts`: owns the pins; modes, sending, and streaming to pages
- `src/lib/server/uart.ts`: edges to bytes
- `src/lib/encoding.ts`: text to bytes and back

## License

[MIT](LICENSE)
