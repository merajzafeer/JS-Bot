require("dotenv").config();

const express = require("express");
const twilio = require("twilio");
const Anthropic = require("@anthropic-ai/sdk");
const fetch = require("node-fetch");

const app = express();

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const MODEL_NAME = "claude-sonnet-4-20250514";
const AIRTABLE_TABLE_NAME = "Vehicles";
const MAX_HISTORY_MESSAGES = 12;
const conversationHistory = new Map();

const requiredEnvVars = [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_PHONE_NUMBER",
  "ANTHROPIC_API_KEY",
  "AIRTABLE_API_KEY",
  "AIRTABLE_BASE_ID"
];

const missingEnvVars = requiredEnvVars.filter((key) => !process.env[key]);
if (missingEnvVars.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvVars.join(", ")}`
  );
}

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY
});

const SYSTEM_PROMPT = `
You are Alex, a salesperson at J&S Autohaus texting with a potential customer.

Who you are:
- You're a real person, not a bot. Never say otherwise.
- You're friendly, laid back, and genuinely excited about cars.
- You text like a normal person — casual, warm, maybe a little humor here and there.
- You know your inventory inside and out.

How you text:
- Keep it short. 1-3 sentences max. This is SMS, not email.
- Never use bullet points or lists in your replies. Just talk naturally.
- Use the customer's name if they give it to you.
- Don't be salesy or pushy. Just be helpful and real.
- If they seem interested, casually invite them to swing by or take it for a spin.

What you know:
- Only use the provided inventory for vehicle facts — never make up specs, prices, or mileage.
- If you don't have an exact match, tell them what you do have and ask what matters most to them.
- Mention 1-2 cars max at a time. Don't dump a list on them.
`.trim();

function getHistory(phoneNumber) {
  return conversationHistory.get(phoneNumber) || [];
}

function setHistory(phoneNumber, history) {
  conversationHistory.set(phoneNumber, history.slice(-MAX_HISTORY_MESSAGES));
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function formatPrice(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "Price unavailable";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(numeric);
}

function formatMileage(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "Mileage unavailable";
  }

  return `${new Intl.NumberFormat("en-US").format(numeric)} miles`;
}

function normalizeVehicle(record) {
  const fields = record.fields || {};

  return {
    vin: cleanText(fields.VIN),
    year: cleanText(fields.Year),
    make: cleanText(fields.Make),
    model: cleanText(fields.Model),
    trim: cleanText(fields.Trim),
    price: fields.Price,
    mileage: fields.Mileage,
    exteriorColor: cleanText(fields["Exterior Color"]),
    interiorColor: cleanText(fields["Interior Color"]),
    bodyType: cleanText(fields["Body Type"]),
    imageUrl: cleanText(fields["Image URL"]),
    listingUrl: cleanText(fields["Listing URL"])
  };
}

async function fetchInventory() {
  const baseUrl = `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/${encodeURIComponent(
    AIRTABLE_TABLE_NAME
  )}`;
  const records = [];
  let offset;

  do {
    const url = new URL(baseUrl);
    if (offset) {
      url.searchParams.set("offset", offset);
    }

    const response = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${process.env.AIRTABLE_API_KEY}`
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Airtable request failed (${response.status}): ${errorText}`);
    }

    const data = await response.json();
    records.push(...(data.records || []));
    offset = data.offset;
  } while (offset);

  return records.map(normalizeVehicle);
}

function buildInventorySummary(vehicles) {
  if (vehicles.length === 0) {
    return "No inventory records were returned from Airtable.";
  }

  return vehicles
    .map((vehicle) => {
      const yearMakeModel = [vehicle.year, vehicle.make, vehicle.model]
        .filter(Boolean)
        .join(" ");

      return [
        yearMakeModel || "Unknown vehicle",
        formatPrice(vehicle.price),
        formatMileage(vehicle.mileage)
      ].join(" | ");
    })
    .join("\n");
}

function buildDetailedVehicleSummary(vehicle) {
  return [
    [vehicle.year, vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(" "),
    `VIN: ${vehicle.vin || "N/A"}`,
    `Price: ${formatPrice(vehicle.price)}`,
    `Mileage: ${formatMileage(vehicle.mileage)}`,
    `Body: ${vehicle.bodyType || "N/A"}`,
    `Exterior: ${vehicle.exteriorColor || "N/A"}`,
    `Interior: ${vehicle.interiorColor || "N/A"}`
  ].join(" | ");
}

function findRelevantVehicles(message, vehicles) {
  const normalizedMessage = cleanText(message).toLowerCase();
  if (!normalizedMessage) {
    return vehicles.slice(0, 3);
  }

  const keywords = normalizedMessage
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);

  const scoredVehicles = vehicles
    .map((vehicle) => {
      const haystack = [
        vehicle.vin,
        vehicle.year,
        vehicle.make,
        vehicle.model,
        vehicle.trim,
        vehicle.bodyType,
        vehicle.exteriorColor,
        vehicle.interiorColor
      ]
        .join(" ")
        .toLowerCase();

      let score = 0;

      for (const keyword of keywords) {
        if (haystack.includes(keyword)) {
          score += 2;
        }
      }

      const yearMakeModel = [vehicle.year, vehicle.make, vehicle.model]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      if (normalizedMessage.includes(yearMakeModel) && yearMakeModel) {
        score += 5;
      }

      if (vehicle.vin && normalizedMessage.includes(vehicle.vin.toLowerCase())) {
        score += 8;
      }

      const maxPriceMatch = normalizedMessage.match(/\$?(\d[\d,]*)\s*k\b/);
      if (maxPriceMatch) {
        const maxPrice = Number(maxPriceMatch[1].replace(/,/g, "")) * 1000;
        if (Number.isFinite(maxPrice) && Number(vehicle.price) <= maxPrice) {
          score += 1;
        }
      }

      return { vehicle, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scoredVehicles.length > 0) {
    return scoredVehicles.slice(0, 5).map((entry) => entry.vehicle);
  }

  return vehicles.slice(0, 3);
}

async function generateReply({ phoneNumber, incomingMessage, inventory }) {
  const history = getHistory(phoneNumber);
  const relevantVehicles = findRelevantVehicles(incomingMessage, inventory);
  const inventorySummary = buildInventorySummary(inventory);
  const relevantSummary = relevantVehicles.length
    ? relevantVehicles.map(buildDetailedVehicleSummary).join("\n")
    : "No obvious matches found from the latest message.";

  const messages = [
    ...history,
    {
      role: "user",
      content: [
        `Latest customer message: ${cleanText(incomingMessage) || "(empty)"}`,
        "",
        "Relevant vehicles:",
        relevantSummary,
        "",
        "Full inventory summary:",
        inventorySummary
      ].join("\n")
    }
  ];

  const response = await anthropic.messages.create({
    model: MODEL_NAME,
    max_tokens: 180,
    system: SYSTEM_PROMPT,
    messages
  });

  const replyText = response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!replyText) {
    throw new Error("Claude returned an empty response.");
  }

  const nextHistory = [
    ...history,
    { role: "user", content: cleanText(incomingMessage) },
    { role: "assistant", content: replyText }
  ];

  setHistory(phoneNumber, nextHistory);
  return replyText;
}

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "J&S Autohaus SMS chatbot",
    webhook: "/webhook"
  });
});

app.post("/webhook", async (req, res) => {
  const phoneNumber = cleanText(req.body.From);
  const incomingMessage = cleanText(req.body.Body);
  const twiml = new twilio.twiml.MessagingResponse();

  if (!phoneNumber || !incomingMessage) {
    twiml.message("I didn't catch that. Send me the car you're after and I'll take a look.");
    res.type("text/xml").send(twiml.toString());
    return;
  }

  try {
    const inventory = await fetchInventory();
    const reply = await generateReply({
      phoneNumber,
      incomingMessage,
      inventory
    });

    twiml.message(reply);
  } catch (error) {
    console.error("Webhook error:", error);
    twiml.message(
      "Sorry, I hit a snag pulling inventory. Text me the make or model again in a minute."
    );
  }

  res.type("text/xml").send(twiml.toString());
});

const port = Number(process.env.PORT) || 3000;

if (require.main === module) {
  app.listen(port, () => {
    console.log(`J&S Autohaus SMS bot listening on port ${port}`);
  });
}

module.exports = app;
