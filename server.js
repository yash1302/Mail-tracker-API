import app from "./app/app.js";
import "./app/cron/sendScheduledEmails.js";

// A short secret can be guessed, and then anyone can log in as any user.
if ((process.env.JWT_SECRET || "").length < 32) {
  console.error("SECURITY: JWT_SECRET must have at least 32 random characters");
}

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
