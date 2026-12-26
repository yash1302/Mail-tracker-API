import { createHash } from "crypto";
import LimitModel from "../models/limit.model.js";
import { createHttpError } from "../../common/httpError.js";

const MINUTE = 60 * 1000;
// Longest time an unfinished request blocks its copy (e.g. after a crash).
const MAX_RUN_MS = 10 * MINUTE;
const REPEAT_WINDOW_MS = 10 * 1000;

const digest = (value) => createHash("sha256").update(value).digest("hex");

// Counts one use in a single database step, so parallel requests are all counted.
const countUse = async (key, windowMs) => {
  const now = new Date();
  const isOpen = { $gt: ["$expiresAt", now] };
  const update = [
    {
      $set: {
        count: { $cond: [isOpen, { $add: ["$count", 1] }, 1] },
        expiresAt: {
          $cond: [isOpen, "$expiresAt", new Date(now.getTime() + windowMs)],
        },
      },
    },
  ];
  const options = { upsert: true, new: true, updatePipeline: true };
  const run = () => LimitModel.findOneAndUpdate({ _id: key }, update, options);
  try {
    return (await run()).count;
  } catch (error) {
    // two first uses at the same moment: the record exists now
    if (error.code !== 11000) throw error;
    return (await run()).count;
  }
};

/**
 * Runs `task` unless the same user sent the same request a moment ago, so a
 * double click does not email someone twice. A failed request can be repeated.
 */
export const runOnce = async ({ userId, action, body, files = [] }, task) => {
  const content = JSON.stringify([
    body,
    files.map((f) => [f.originalname, digest(f.buffer)]),
  ]);
  const key = `once:${action}:${userId}:${digest(content)}`;
  if ((await countUse(key, MAX_RUN_MS)) > 1) {
    throw createHttpError(409, "This was already sent a moment ago");
  }
  let result;
  try {
    result = await task();
  } catch (error) {
    await LimitModel.deleteOne({ _id: key });
    throw error;
  }
  // The task is done, so a problem here must not turn it into an error.
  await LimitModel.updateOne(
    { _id: key },
    { expiresAt: new Date(Date.now() + REPEAT_WINDOW_MS) },
  ).catch((error) => console.error("runOnce cleanup failed:", error.message));
  return result;
};
