import {
  cleanAiEmailBody,
  formatConversationForAI,
  buildAIReplyPrompt,
  generateGeminiReply,
} from "../../common/utils.js";
import { createHttpError } from "../../common/httpError.js";
import { LIMITS, optionalString, requireString } from "../../common/validate.js";
import Message from "../models/messageModel.js";
import { getUserByIdService } from "../services/user.services.js";

const readAiAnswer = (text = "") => {
  const answer = JSON.parse(text.replace(/```(?:json)?/g, "").trim());
  if (typeof answer?.body !== "string") throw new Error("The answer has no body");
  return answer;
};

export const generateAIReply = async (
  userId,
  rawThreadId,
  rawTone,
  type = "followup",
) => {
  const threadId = requireString(rawThreadId, "threadId", LIMITS.name);
  const tone = optionalString(rawTone, "tone", LIMITS.name) || "professional";

  // Get all thread messages
  const messages = await Message.find({
    userId,
    threadId,
  })
    .sort({
      createdAt: 1,
    })
    .lean();

  const existingSubject =
    messages.find((m) => m.subject)?.subject?.trim() || "";

  let finalSubject = "";

  if (existingSubject) {
    finalSubject = existingSubject.startsWith("Re:")
      ? existingSubject
      : `Re: ${existingSubject}`;
  }

  if (!messages.length) {
    throw createHttpError(404, "No messages found for this thread");
  }

  // Clean bodies
  const cleanedMessages = messages.map((msg) => ({
    ...msg,

    cleanBody: cleanAiEmailBody(
      msg.textBody || msg.htmlBody || msg.bodyPreview || "",
    ),
  }));

  // Format conversation
  const conversation = formatConversationForAI(cleanedMessages);

  const user = await getUserByIdService(userId);

  // Build prompt
  const prompt = buildAIReplyPrompt({
    tone,
    conversation,
    type,
    subject: finalSubject,
    senderName: user?.name,
  });

  let parsed;
  try {
    const aiResponse = await generateGeminiReply({
      prompt,
      systemInstruction: `
You are an advanced AI email assistant.

Your task is to generate highly contextual
professional emails based on complete thread history.

You must:
- Understand conversation flow
- Understand sender intent
- Generate natural responses
- Avoid repetition
- Keep emails concise and human-like
- Maintain continuity across replies/followups
`,
    });
    parsed = readAiAnswer(aiResponse);
  } catch (error) {
    console.error("Generate AI Reply Error:", error.message);
    throw createHttpError(502, "Failed to generate AI reply");
  }

  return {
    success: true,
    data: {
      threadId,
      tone,
      subject: parsed.subject || finalSubject,
      reply: parsed.body,
    },
  };
};
