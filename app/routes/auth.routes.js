import express from "express";
import {
  signupWithGoogle,
  googleAuthCallback,
  refreshAccessTokenController,
} from "../controllers/authController.js";
import { authRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";

const authRouter = express.Router();
const {
  SIGNUP_GOOGLE,
  OAUTH_CALLBACK,
  REFRESH_TOKEN,
} = authRoutesConstants;
authRouter.get(SIGNUP_GOOGLE, signupWithGoogle);
authRouter.get(OAUTH_CALLBACK, googleAuthCallback);

authRouter.post(REFRESH_TOKEN, async (req, res, next) => {
  try {
    const { refreshToken } = req?.body;
    const newAccessToken = await refreshAccessTokenController(refreshToken);
    res.status(200).json(new responseHandler(newAccessToken));
  } catch (error) {
    next(error);
  }
});

export default authRouter;
