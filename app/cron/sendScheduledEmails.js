import cron from "node-cron";
import { processDueScheduledEmailsController } from "../controllers/scheduledEmail.controller.js";

// Uses the app's existing MongoDB connection (mongoose buffers queries until it is ready).

let isRunning = false;

const runScheduledEmailDispatcher = async () => {
  // a slow run (many recipients) must not overlap with the next tick
  if (isRunning) return;
  isRunning = true;

  try {
    const summary = await processDueScheduledEmailsController();
    if (summary.processed > 0) {
      console.log("Scheduled email dispatcher:", summary);
    }
  } catch (error) {
    console.error("Scheduled email dispatcher failed:", error);
  } finally {
    isRunning = false;
  }
};

// every minute
cron.schedule("* * * * *", runScheduledEmailDispatcher);

console.log("Scheduled Email Dispatcher Initialized");

// catch up on anything that became due while the server was down
runScheduledEmailDispatcher();
