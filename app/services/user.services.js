import User from "../models/userModel.js";

const IGNORE_CASE = { locale: "en", strength: 2 };

export const createUserService = async (user) => User.create(user);

// Older accounts can have capital letters in their email.
export const findUserByEmailService = async (email) =>
  User.findOne({ email }).collation(IGNORE_CASE);

export const findUserByGoogleIdService = async (googleId) =>
  User.findOne({ googleId });

export const getUserByIdService = async (userId) => User.findById(userId);
