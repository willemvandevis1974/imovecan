# iMove CAN

A local settings editor and live monitor for the iMove with the Bafang H700, CR A101.C 36 V / 15 A controller and three-level display. Derived from [Bafang CANable Pro](https://github.com/mdi-9/bafang_canable_pro/tree/4eaa737). This is an independent project.

## Install on Android

1. Open [iMove CAN](https://willemvandevis1974.github.io/imovecan/) in Chrome while online. Wait for **Ready offline**.
2. Tap **Install app** if it appears, or open [Chrome’s menu](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=en) and choose **Add to Home screen → Install**. Close the tab and open the new icon. You can try the example settings without connecting anything.
3. Use a phone with USB host support and a data cable or USB OTG adapter. Follow the connection steps below, granting Chrome access to the CANable when Android asks. Keep the screen awake and the app in the foreground. Start with **Read bike** and **Save backup**. USB communication on Android still needs verification with the actual adapter.

**Ready offline** means the web app is stored on this device. **Offline preview** means the bike is disconnected. The app always starts with example data. It communicates with the bike directly over USB and does not upload settings or backups. Keep downloaded backups separately. Clearing site data can remove the offline copy and browser storage.

When an update is ready, finish the session and close all iMove CAN windows and tabs before reopening. The app never reloads automatically during a session.

## Run locally on a computer

Use Node.js 20 or newer. From this folder, run `npm start` and open [the local editor](http://127.0.0.1:8791/) in Chrome or Edge with WebUSB. No package installation is needed for the browser editor. The server binds to the local computer and serves only the application files.

## Connect to the bike

1. With the system powered down, fit the matching five-pin CANable inline between the harness and the original display. See the [upstream wiring diagram](https://github.com/mdi-9/bafang_canable_pro/blob/4eaa737/UCAN_wiring.JPG). Use a compatible assembled adapter.
2. Connect USB, power up the display and close any other reader using the adapter. The battery alone may broadcast while the drive is asleep.
3. Choose **Connect bike**. On first use, select **canable gs_usb** in the browser. After that, the app uses the first connected CANable with USB permission. Shift-click **Connect bike** to choose another adapter. A failed connection releases the adapter so you can connect again. The initial offline screen uses examples. Connecting replaces them with a fresh read.
4. Save an original backup. Keep the bike stationary and the pedals still. Select **Review changes** to check the exact field differences. Use **Write to bike** to apply reviewed edits. Checksum recovery has a separate confirmation.
5. Keep the system powered until verification finishes. If a change fails, read again before retrying. Multiple blocks are written separately, so earlier changes may already be present. Restore a saved file or select **Load previous** to stage the last pre-write backup. Review it before writing.

The monitor requires a 48 MHz gs_usb adapter with USB ID 1d50:606f at 250 kbit/s. If the bike sleeps, turn on the display and select **Reconnect**. This reads the settings again using the open USB connection. If the adapter disconnected, plug it back in and select **Connect bike**.

## What the editor covers

- **Pedal assistance** maps PAS 1, 2 and 3 to slots 3, 5 and 9. Set maximum current as a percentage of the controller current, support ratio and relative speed limit. The calculated amp values are ceilings. All nine slots can be viewed or edited. The display still selects only three. Acceleration bytes are preserved, including on restore.
- **Speed and wheel** includes the configured speed limit, wheel size, measured tyre circumference and overall current ceiling up to 15 A. The calculated speed in km/h is rotor RPM divided by the reduction ratio, multiplied by wheel travel in mm and 0.00006. This is a geometric estimate. It does not establish how the firmware enforces the limit.
- **Motor and startup** includes rotor RPM, startup angle, walk assist, support ceiling, starting current and current rise and fall times. Advanced sections cover drivetrain calibration, lighting, service reminder, controller capacity, range, low-charge behavior and six torque profiles.
- **Live data** graphs speed and estimated electrical input in watts, calculated from controller voltage and current. CSV export includes timestamps, speed, current, voltage, input power, cadence, raw torque sensor voltage, PAS, battery readings and temperatures. The session buffer holds up to 60,000 recent speed samples. Export before reconnecting or closing the page.
- **Bike details** shows controller and display identification, battery and drivetrain data, per-slot ride history and raw read-only blocks. A controller capacity setting may differ from the actual battery capacity.

## Estimated maximum assist speed

Each PAS row uses linear interpolation between three H700 measurements (65% → 23.5 km/h, 75% → 26.5 km/h, 100% → 30.0 km/h). For example, 70% gives 25.0 km/h and 80% gives 27.2 km/h. Below 65%, the app assumes a straight line to 0 km/h at 0%.

The reference configuration assumes 2,956 rotor rpm, a 13.5∶1 reduction and a 2,249 mm wheel circumference. Changes to these settings scale the curve in proportion to the calculated rotor-based road speed. The app caps the result at the configured top speed and rounds only the displayed estimate to one decimal place. Available power, load and firmware behaviour can affect the actual speed.

## How support and max current work together

In **Assistance preview**, choose a PAS level and move **Your pedal power**. The rising line shows how much motor power the support ratio requests. The flat section shows where current limits the estimate. Editing support or current selects that level and adds a dashed line for the original settings. The example, rider slider, voltage and efficiency only affect the preview.

[Bafang’s BESST Pro manual, section 5.2](https://www.bafang-e.com/Uploaded/Labels/BESST%20Pro%20Upper%20Computer%20Software%20Operation%20Manual%20_V1.7%20%28EN%29.pdf#page=42) defines assistance as motor output relative to rider power and max power as a level’s percentage of the current limit. The preview assumes the current limit applies to battery input, steady pedalling below the speed cutoff, 36 V and 80% efficiency. Voltage and efficiency are adjustable assumptions. This is a simplified estimate. The H700’s actual output depends on cadence, speed, torque sensing, temperature, battery state and controller behaviour.

- Motor power requested = pedal watts × support percentage.
- Electrical input ceiling = controller amps × max current percentage × voltage.
- Estimated motor output = the lower of requested power and the electrical ceiling times efficiency.
- Effective support = estimated motor output divided by pedal watts, expressed as a percentage. At zero pedal power this ratio is undefined.

With 500% support, 10% max current and a 15 A controller, the current ceiling is 1.5 A. At the default assumptions that gives 54 W electrical input and about 43 W motor output. At 5 W of pedalling the model requests 25 W. At 100 W it requests 500 W but predicts only 43 W of motor output. The extra support changes how soon the motor reaches the ceiling.

## Verification and limits

The controller, display and battery were read on an actual iMove. The monitor received live data and both 256-byte ride records. Reading and writing are different capabilities. On one CR A101.C, a write changed the PAS speed limits while the maximum rotor speed still read back at its previous value. The controller returned a checksum inconsistent with those bytes, even after power-up. This observation does not establish whether other rotor speed values are writable. An accepted setting can have no effect on a particular firmware. The torque profiles, service reminder and advanced fields in particular need physical validation.

The editor checks identity, fresh stationary telemetry and unchanged blocks before writing. It patches individual fields in the original bytes, backs up locally, reads each changed block back and rechecks a mismatch once without repeating the write. A persistent mismatch stops the write sequence. The error lists requested and returned values, matching settings and any skipped changes. Select **Read bike** to replace the proposals with the current values. The comparison stays visible in the same session if the affected block is unchanged.

### Recovering a 0x6011 checksum mismatch

If two reads of block 0x6011 agree but its checksum is invalid, the editor shows the returned values in read-only mode and blocks normal writes and restores. No automatic repair runs.

1. Select **Read bike**. The editor checks the last valid pre-write backup in this browser. You can also use **Choose pre-write backup**. The firmware must match. Recovery requires all 63 data bytes to agree with the backup except for reductions to the three active PAS speed limits.
2. Select **Review checksum repair** and check the returned rotor speed, PAS limits and proposed checksum. Cancel if any value is unexpected.
3. **Write corrected block** sends all 64 bytes once. Only the checksum byte differs from the current read. Keep the bike stationary and powered throughout. A diagnostic copy is saved separately before the write. The app checks live telemetry, rechecks identity and the reviewed block, then verifies two readbacks and reloads the settings. A failure does not trigger a second write.

This recovery was verified on one CR A101.C. It preserved the settings returned by the controller. It does not retry the original RPM request.

A backup contains raw data including ride history. Restore only stages recognized editable fields for matching firmware. Logs and backups stay local. Keep private captures out of public commits.

For 0x6010 the tested controller returned a zero final byte despite a nonzero byte sum. The editor preserves that zero convention and recomputes normal checksums on checksummed blocks. This differs from upstream and still needs a real write test. Controller protection thresholds, motor electrical constants, identity, odometer and unknown data stay read-only. There is no firmware flashing or motor calibration command. Input ranges are software validation limits, not hardware ratings. Only use settings compatible with the equipment and applicable local rules.

## Developer tools

- `npm test` runs offline tests with Node.js. No hardware is needed.
- `npm ci --ignore-scripts` installs the optional USB dependency for the Node readers on platforms with prebuilt binaries.
- After editing browser assets, run `npm run offline` to refresh `offline-files.js`, then `npm test`. Commit the generated file with the changes. Pages serves the root of `main`. To test the install flow locally, run `PORT=18871 npm start` and open `http://127.0.0.1:18871/?pwa` on a separate port from normal development.
- `npm run read -- original.imove.json` reads configuration and saves a new backup without overwriting an existing file.
- `npm run imove -- 30` passively logs 30 seconds in hardware listen-only mode to `logs/`. The optional `--probe` argument before the duration switches to normal bus acknowledgement and requests one controller telemetry message.

## License and credits

GPL-3.0-or-later, see [LICENSE](LICENSE). The Node monitor uses the upstream Bafang parser and constants. The iMove-specific UI, CAN reader, transaction handling, settings patches and tests adapt the CANable Pro protocol, framing, field maps and ride-record decoding from upstream revision 4eaa737.
