// Error with an HTTP status (and optional structured details) that the global
// error handler in app/app.js turns into a JSON response.
export const createHttpError = (statusCode, message, details) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (details !== undefined) error.details = details;
  return error;
};
