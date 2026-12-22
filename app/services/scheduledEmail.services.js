import ScheduledEmailModel, {
  SCHEDULED_EMAIL_STATUS,
} from "../models/scheduledEmail.model.js";

const { SCHEDULED, PROCESSING, FAILED } = SCHEDULED_EMAIL_STATUS;

export const createScheduledEmailService = async (data) => {
  return ScheduledEmailModel.create(data);
};

export const getScheduledEmailsService = async ({
  userId,
  gmailAccountId,
  status,
}) => {
  const query = { userId };
  if (gmailAccountId) query.gmailAccountId = gmailAccountId;
  if (status) query.status = status;

  return ScheduledEmailModel.find(query).sort({ scheduledAt: 1 }).lean();
};

export const getScheduledEmailByIdService = async (scheduledEmailId, userId) => {
  return ScheduledEmailModel.findOne({ _id: scheduledEmailId, userId });
};

// Updates only while the email is still waiting to be sent, so an edit can
// never race with the dispatcher.
export const updatePendingScheduledEmailService = async (
  scheduledEmailId,
  userId,
  update,
) => {
  return ScheduledEmailModel.findOneAndUpdate(
    { _id: scheduledEmailId, userId, status: SCHEDULED },
    { $set: { ...update, updatedAt: new Date() } },
    { new: true },
  );
};

// Atomically claims one due email (Scheduled -> Processing) so that it is sent
// once even if two dispatchers run at the same time.
export const claimDueScheduledEmailService = async (now = new Date()) => {
  return ScheduledEmailModel.findOneAndUpdate(
    { status: SCHEDULED, nextAttemptAt: { $lte: now } },
    {
      $set: { status: PROCESSING, lockedAt: now, updatedAt: now },
      $inc: { attempts: 1 },
    },
    { new: true, sort: { nextAttemptAt: 1 } },
  );
};

export const finishScheduledEmailService = async (scheduledEmailId, update) => {
  return ScheduledEmailModel.findByIdAndUpdate(
    scheduledEmailId,
    { $set: { ...update, lockedAt: null, updatedAt: new Date() } },
    { new: true },
  );
};

// Emails stuck in Processing (server crashed mid-send) are marked Failed rather
// than retried, because some recipients may already have received them.
export const failStaleProcessingEmailsService = async (staleBefore) => {
  return ScheduledEmailModel.updateMany(
    { status: PROCESSING, lockedAt: { $lte: staleBefore } },
    {
      $set: {
        status: FAILED,
        lastError:
          "Sending was interrupted. Check Sent mail before rescheduling.",
        lockedAt: null,
        updatedAt: new Date(),
      },
    },
  );
};
