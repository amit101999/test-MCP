const express = require("express");
const crypto = require("crypto");

const app = express();
app.set("trust proxy", 1); // Ensures https:// is detected behind hosts/ngrok
app.use(express.json());
app.use(express.static(__dirname));

// Stores pending and completed job results in memory
const jobs = {};

// 1. Trigger Claude Routine
app.post("/run-claude", async (req, res) => {
  const { url, token, text } = req.body;

  if (!url || !token || !text) {
    return res
      .status(400)
      .json({ error: { message: "Missing url, token, or text." } });
  }

  const jobId = "job_" + crypto.randomBytes(6).toString("hex");
  const baseUrl =
    process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`;
  const callbackUrl = `${baseUrl}/callback`;

  // Append webhook instructions to the prompt sent to Claude
  const promptWithWebhook = `${text}

---
IMPORTANT CALLBACK INSTRUCTION:
After completing the task above, send your final output as a JSON POST request to this webhook URL:
${callbackUrl}

Use this exact JSON structure:
{"jobId": "${jobId}", "result": "<your final output here>"}

Example curl command:
curl -X POST "${callbackUrl}" -H "Content-Type: application/json" -d '{"jobId": "${jobId}", "result": "YOUR_ESCAPED_RESULT"}'`;

  jobs[jobId] = { status: "pending", result: null };

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: promptWithWebhook }),
    });

    const data = await response.json();

    if (!response.ok) {
      delete jobs[jobId];
      return res.status(response.status).json(data);
    }

    res.json({
      jobId,
      callbackUrl,
      ...data,
    });
  } catch (error) {
    delete jobs[jobId];
    res.status(500).json({ error: { message: error.message } });
  }
});

// 2. Webhook Endpoint (Claude sends the final result here)
app.post("/callback", (req, res) => {
  const { jobId, result, output, text } = req.body;
  const finalOutput = result ?? output ?? text ?? JSON.stringify(req.body);

  if (!jobId || !jobs[jobId]) {
    return res.status(404).json({ error: "Unknown or missing jobId" });
  }

  jobs[jobId] = {
    status: "completed",
    result:
      typeof finalOutput === "string"
        ? finalOutput
        : JSON.stringify(finalOutput, null, 2),
  };

  console.log(`Webhook received for ${jobId}`);
  res.json({ ok: true });
});

// 3. Frontend Polling Endpoint
app.get("/result/:jobId", (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }
  res.json(job);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
