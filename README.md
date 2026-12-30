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

The service file expects the user `pi`, the repo at `/home/pi/gpio-debug` and Node at
`/usr/local/bin/node`. Edit it first if yours differ.

Stop it with `sudo systemctl stop gpio-debug`, which puts every pin it changed back as it was. There is no sign-in: anyone on
the network can drive the pins.

`npm test` checks the UART decoder, the encodings and the demo; `npm run check` checks types.

## Update

From the repo:

```sh
git pull
npm install && npm run build
sudo cp deploy/gpio-debug.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl restart gpio-debug
```

## Remove

```sh
sudo systemctl disable --now gpio-debug
sudo rm /etc/systemd/system/gpio-debug.service && sudo systemctl daemon-reload
rm -rf ~/gpio-debug                 # wherever you cloned it
```

This leaves Node and pigpio installed, and `pigpiod` may still be running. If nothing else uses
it, stop it with `sudo systemctl disable --now pigpiod`.

## Demo

Add `?demo` to the address, as in `http://localhost:5173/?demo`, to try the page without a Pi.
Every mode works on every pin but the reserved GPIO0 and GPIO1, with made-up signals and a UART
device that echoes. It all runs in the browser: no real pin is read or changed.

## Layout

- `src/lib/server/pigpio.ts`: pigpiod's socket protocol
- `src/lib/server/hub.ts`: owns the pins; modes, sending, and streaming to pages
- `src/lib/server/uart.ts`: edges to bytes
- `src/lib/demo.ts`: the made-up Pi behind `?demo`
- `src/lib/encoding.ts`: text to bytes and back

## License

[MIT](LICENSE)
