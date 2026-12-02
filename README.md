# AgriVision Pest Detection

## Alerts and email setup

The dashboard displays live pest alerts for detections received over MQTT and
for pests found in uploaded images or videos. Browser audio is optional: open
the command console and select **Enable alert sound**. Browsers require this
user action before playing audio.

Email alerts are sent for each newly registered detection. Configure SMTP
credentials in a local `.env` file in the repository root; the backend reads
these settings when it starts.

1. Copy the example configuration:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Edit `.env` and set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, and
   `ALERT_EMAIL_TO`. `SMTP_FROM` defaults to `SMTP_USER`. For Gmail, use an
   [App Password](https://support.google.com/accounts/answer/185833), not your
   account password. Keep `.env` private; it is excluded from Git.

   Port `587` with `SMTP_USE_SSL=false` uses STARTTLS. For providers that use
   implicit TLS, set the provider's SSL port (usually `465`) and
   `SMTP_USE_SSL=true`.

3. Start the backend from the repository root, then start the frontend in a
   second terminal:

   ```powershell
   .\.venv\Scripts\Activate.ps1
   python -m uvicorn backend.server:app --reload
   ```

   ```powershell
   Set-Location frontend
   npm run dev
   ```

   Vite proxies `/api`, `/ws`, and `/outputs` to `http://127.0.0.1:8000` by
   default. To use a different backend address in development, set
   `VITE_BACKEND_URL` in `frontend/.env.local`. In production, route those same
   paths from the frontend origin to the backend.

4. Open the frontend, select **Open Console**, and choose **Send test email**.
   The console reports whether email is configured and updates its delivery
   status while it is open. Restart the backend after changing `.env`.

Without SMTP settings, browser alerts and detection logging continue to work;
only email delivery is disabled. The backend reports this state through
`GET /api/health` (`email_alerts_configured` and `email_alerts`).
