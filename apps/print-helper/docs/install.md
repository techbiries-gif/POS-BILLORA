# Print Helper Setup Guide

The print helper is a small program that lets the till print receipts straight to your store's network printer when the hub is offline. It runs on Windows PCs, Linux computers, and Android tablets. Install one copy on each till device.

## Download

1. Go to the hub page at `/downloads` in your browser.
2. Download the binary and installer script together for your device:
   - **Windows:** `pos-print-helper-windows-x64.exe` and `install.ps1`
   - **Linux:** `pos-print-helper-linux-x64` and `install.sh`
   - **Android:** `pos-print-helper.apk`

Keep the binary and installer script in the same folder for Windows and Linux.

## Windows Install

1. Open PowerShell (search for "PowerShell" and choose "PowerShell").
2. Go to the folder where you downloaded the files:
   ```
   cd Downloads
   ```
3. Run the installer:
   ```
   powershell -ExecutionPolicy Bypass -File install.ps1
   ```
   If the binary is in a different folder, add the path:
   ```
   powershell -ExecutionPolicy Bypass -File install.ps1 -Binary "C:\path\to\pos-print-helper-windows-x64.exe"
   ```
4. The installer will display messages showing what it is doing. Wait for it to finish.
5. If the installer is successful, it will print:
   ```
   Binary: C:\Users\YourName\AppData\Local\pos-print-helper\pos-print-helper.exe (updated)
   Task:   'POS Print Helper' registered (at logon of DOMAIN\YourName)
   Helper is answering on http://127.0.0.1:9123/v1/hello (version 0.1.0)
   ```
6. The helper is now installed and running. It will start automatically each time you log in.

**Where logs are stored:** `%LOCALAPPDATA%\pos-print-helper\logs` (usually `C:\Users\YourName\AppData\Local\pos-print-helper\logs`).

**To uninstall:** Open PowerShell and run:
```
powershell -ExecutionPolicy Bypass -File uninstall.ps1
```
(Keep the uninstall.ps1 script in the same folder as before, or download it again.)

## Linux Install

1. Open a terminal.
2. Go to the folder where you downloaded the files:
   ```
   cd ~/Downloads
   ```
3. Make the files executable:
   ```
   chmod +x install.sh pos-print-helper-linux-x64
   ```
4. Run the installer:
   ```
   bash install.sh --binary ./pos-print-helper-linux-x64
   ```
   The installer will display messages showing what it is doing. If your system does not have `systemd` user services (or if you want to install the binary only without auto-start), add `--no-systemd`:
   ```
   bash install.sh --binary ./pos-print-helper-linux-x64 --no-systemd
   ```
5. The installer may ask for permission to enable "linger" mode. If it shows a warning, ask your system administrator to run:
   ```
   sudo loginctl enable-linger $USER
   ```
   This allows the helper to start even before you log in.
6. If the installer is successful, it will print something like:
   ```
   Binary: /home/username/.local/bin/pos-print-helper (updated)
   Unit:   /home/username/.config/systemd/user/pos-print-helper.service (updated)
   Helper is answering on http://127.0.0.1:9123/v1/hello
   ```
7. The helper is now installed and running. It will start automatically at boot (or at login, depending on your system).

**Where logs are stored:** `~/.local/state/pos-print-helper/logs` (usually `/home/username/.local/state/pos-print-helper/logs`).

To view logs:
```
journalctl --user -u pos-print-helper -n 50
```

**To uninstall:** Open a terminal and run:
```
bash uninstall.sh
```
(Keep the uninstall.sh script in the same folder as before, or download it again.)

## Android Install

1. On your Android tablet, open your browser and go to the hub page at `/downloads`.
2. Download and tap to open `pos-print-helper.apk`.
3. When asked "Do you want to install this app from this source?", tap **Allow**. You will only be asked once.
4. Wait for the installation to complete. Then tap **Open** or find **POS Print Helper** in your app drawer and tap it.
5. The first screen explains notifications. Read it and tap **Continue**.
6. Android will ask for notification permission. Tap **Allow**. This notification is how you know the helper is running.
7. The next screen explains battery optimisation. Read it and tap **Continue**.
8. Android will ask to allow "ignore battery optimisations" for this app. Tap **Allow**. This keeps the helper running when the screen is off.
9. Return to the app. You should see the status "Running" or "Stopped", the version number, and the hub domain.
10. If the status shows "Stopped", tap the **Start** button. The status should change to "Running" and you will see a notification at the top.
11. Open your app switcher (swipe up from the bottom, or tap the recent apps button) and find **POS Print Helper**. Hold it and choose "Lock" or "Pin to top" if your tablet offers this option. This prevents Android from stopping the helper when you switch apps.

**Where logs are stored:** Logs are kept in the app's private folder and are not easily visible without developer tools. If you need logs, ask an administrator to retrieve them via `adb`.

## Till Setup

After installing the helper on your device, set it up with the till:

1. Open your browser and go to your hub address.
2. Log in and pair your device (if this is your first time).
3. Look for the "Device Check" button and press it. The till will check that the helper is running and that printing will work.
4. When asked to allow "local network access", tap **Allow**. This permission lets the till talk to the helper.
5. Press the "Test print through helper" button. A test receipt should print. If it does, the setup is complete.

## Managed Chrome Policy (Optional)

If you have many Windows or Linux computers and want to skip the "local network access" permission prompt, your IT team can set a Chrome policy on each computer:

1. On each computer, create or edit the file:
   - **Windows:** `C:\Program Files\Google\Chrome\Application\policies\managed\chrome_policies.json`
   - **Linux:** `/etc/chromium/policies/managed/policies.json`

2. Add this entry with your hub address (replace `h-abc123.hub.example.ph` with your actual hub address):
   ```json
   {
     "LocalNetworkAccessAllowedForUrls": ["https://h-abc123.hub.example.ph"]
   }
   ```

3. Restart Chrome. The permission prompt will no longer appear.

## Supported Devices

- **Windows:** Windows 10 and 11 (64-bit)
- **Linux:** Any Linux with systemd (most common distributions)
- **Android:** Android 8 and higher

**Not supported:** iPhone and iPad.

## Printer Statuses

When the till tries to print, the helper will report one of these statuses:

| Status | What It Means | What The Till Does |
|--------|---------------|-------------------|
| `printed` | The receipt printed successfully. | Nothing — the invoice is complete. |
| `failed` | The printer was not reachable or not ready. No bytes were sent. | Safe to retry or queue for later. |
| `uncertain` | Some bytes reached the printer but something went wrong partway through (e.g., the connection dropped). | The till asks "Did the invoice print?" and offers to print again if needed. This prevents printing two originals by mistake. |

## Troubleshooting

| Symptom | What It Means | What To Do |
|---------|---------------|-----------|
| Helper does not start (Windows/Linux) | The program did not begin running. | Restart the computer. If it still fails, delete the helper folder (`%LOCALAPPDATA%\pos-print-helper` on Windows or `~/.local/bin/pos-print-helper` on Linux) and reinstall. |
| `absent` message on till | The till cannot reach the helper on this device. The helper is not running or the network is misconfigured. | On Windows/Linux: open `http://127.0.0.1:9123/v1/hello` in your browser. If you get "connection refused", restart the computer and check the logs (see below). On Android: make sure the helper app is running (you should see the notification "POS print helper is running"). |
| `blocked` message on till | Chrome blocked the till from reaching the helper. | Tap "Allow local network access" when prompted. If you do not see a prompt, ask your IT team to set the Chrome policy (see section above). |
| `outdated` message on till | The helper version is too old. | Reinstall the helper by downloading a fresh copy from the hub and running the installer again. |
| Receipt does not print (`offline`) | The printer is turned off or not connected to the network. | Turn on the printer and check that the network cable is plugged in. |
| Receipt does not print (`paper_out`) | The printer is out of paper. | Load paper into the printer. |
| Receipt does not print (`cover_open`) | The printer cover is open (usually to load paper or clear a jam). | Close the cover and try printing again. |
| Receipt does not print (`timeout`) | The printer took too long to respond. This can happen if the network is slow or the printer is busy. | Wait a moment and try printing again. If it keeps happening, restart the printer and the till. |
| Receipt does not print (`unknown`) | An unexpected problem occurred. | Try again. If it keeps happening, restart the printer and the till. |
| Printer shows as `printer_not_private` | The till tried to use a printer on the public internet instead of your store's local network. This is blocked for security. | Check that the printer address is a local network address like `192.168.1.50` or `printer.local`. Do not use public IP addresses. |

## Where Logs Are Stored

Logs help troubleshoot problems. They do not contain sales data — only connection events and errors.

- **Windows:** `%LOCALAPPDATA%\pos-print-helper\logs` (usually `C:\Users\YourName\AppData\Local\pos-print-helper\logs`)
- **Linux:** `~/.local/state/pos-print-helper/logs` (usually `/home/username/.local/state/pos-print-helper/logs`)
- **Android:** Logs are in the app's private folder (not easily accessible without developer tools)

To view logs:
- **Windows:** Open File Explorer, paste the path above into the address bar, and open the files with a text editor.
- **Linux:** Open a terminal and run:
  ```
  journalctl --user -u pos-print-helper -n 50
  ```
