# J&S Autohaus SMS Chatbot

Node.js SMS chatbot for J&S Autohaus using Express, Twilio webhooks, Anthropic Claude, and Airtable inventory data.

## What it does

- Receives incoming SMS messages from Twilio at `POST /webhook`
- Stores in-memory conversation history per phone number with a `Map`
- Fetches up to 100 live vehicle records from Airtable on every message
- Sends conversation context plus inventory context to Claude
- Responds to Twilio with TwiML so the customer gets a text back

## Project files

- `index.js`: Express server, webhook handler, Airtable fetch, Claude prompt logic
- `.env.example`: required environment variables
- `package.json`: app metadata and dependencies

## Local setup

1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env`.
3. Fill in your real credentials:
   - `TWILIO_ACCOUNT_SID`
   - `TWILIO_AUTH_TOKEN`
   - `TWILIO_PHONE_NUMBER`
   - `ANTHROPIC_API_KEY`
   - `AIRTABLE_API_KEY`
   - `AIRTABLE_BASE_ID`
4. Install dependencies:

```bash
npm install
```

5. Start the server:

```bash
npm start
```

6. Your local webhook URL will be:

```text
http://localhost:3000/webhook
```

To test with Twilio locally, expose the app with a public tunnel such as ngrok, then point your Twilio number's incoming message webhook to:

```text
https://your-public-url/webhook
```

## Airtable schema

The server expects a base with a `Vehicles` table containing these fields:

- `VIN`
- `Year`
- `Make`
- `Model`
- `Trim`
- `Price`
- `Mileage`
- `Exterior Color`
- `Interior Color`
- `Body Type`
- `Image URL`
- `Listing URL`

## Twilio setup

1. Open your Twilio phone number configuration.
2. Under the messaging webhook for incoming messages, set the URL to your deployed endpoint:

```text
https://your-domain.com/webhook
```

3. Set the HTTP method to `POST`.
4. Save the configuration.

## Render deployment

1. Push this project to a GitHub repository.
2. Log in to Render and create a new `Web Service`.
3. Connect the GitHub repo that contains this project.
4. Use these settings:
   - Runtime: `Node`
   - Build Command: `npm install`
   - Start Command: `npm start`
5. In the Render dashboard, add these environment variables:
   - `TWILIO_ACCOUNT_SID`
   - `TWILIO_AUTH_TOKEN`
   - `TWILIO_PHONE_NUMBER`
   - `ANTHROPIC_API_KEY`
   - `AIRTABLE_API_KEY`
   - `AIRTABLE_BASE_ID`
   - `PORT` set to `3000` or leave it unset and let Render assign one
6. Deploy the service.
7. After deployment, copy the public Render URL and add `/webhook` to the end.
8. Paste that full URL into the Twilio phone number's incoming message webhook setting.

Example:

```text
https://your-render-service.onrender.com/webhook
```

## Notes

- Conversation history is stored in memory, so it resets whenever the server restarts.
- The webhook fetches up to 100 Airtable records per incoming message.
- Vehicle URLs are stored from Airtable but not sent in the condensed inventory summary passed to Claude.
