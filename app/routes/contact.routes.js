import express from "express";
import { contactRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import {
  bulkUpsertContactsController,
  createContactController,
  deleteContactController,
  getContactController,
  getContactsController,
  updateContactController,
} from "../controllers/contact.controller.js";

const {
  GET_CONTACTS,
  CREATE_CONTACT,
  BULK_UPSERT,
  GET_CONTACT,
  UPDATE_CONTACT,
  DELETE_CONTACT,
} = contactRoutesConstants;

const contactRoutes = express.Router();

// userId always comes from the JWT, so users only ever see their own contacts.
const handle = (controller, status = 200) => async (req, res, next) => {
  try {
    const result = await controller(req, res.locals.id);
    res.status(status).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
};

contactRoutes.get(
  GET_CONTACTS,
  authenticateJwtToken,
  handle((req, userId) => getContactsController(userId, req.query)),
);

contactRoutes.post(
  CREATE_CONTACT,
  authenticateJwtToken,
  handle((req, userId) => createContactController(userId, req.body), 201),
);

// registered before "/:contactId" so "bulk" is not read as an id
contactRoutes.post(
  BULK_UPSERT,
  authenticateJwtToken,
  handle((req, userId) => bulkUpsertContactsController(userId, req.body)),
);

contactRoutes.get(
  GET_CONTACT,
  authenticateJwtToken,
  handle((req, userId) => getContactController(userId, req.params.contactId)),
);

contactRoutes.put(
  UPDATE_CONTACT,
  authenticateJwtToken,
  handle((req, userId) =>
    updateContactController(userId, req.params.contactId, req.body),
  ),
);

contactRoutes.delete(
  DELETE_CONTACT,
  authenticateJwtToken,
  handle((req, userId) => deleteContactController(userId, req.params.contactId)),
);

export default contactRoutes;
