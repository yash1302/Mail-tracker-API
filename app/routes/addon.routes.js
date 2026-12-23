import express from "express";
import { addonRoutesConstants } from "../../constants/routes.constants.js";
import { openMessageController } from "../controllers/addon.controller.js";

const addonRoutes = express.Router();

// Google signs these requests, so they use its token instead of our login token.
addonRoutes.post(addonRoutesConstants.GMAIL_MESSAGE, openMessageController);

export default addonRoutes;
