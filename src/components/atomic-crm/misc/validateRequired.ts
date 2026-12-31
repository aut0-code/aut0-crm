import { required, type Validator } from "ra-core";

const checkRequired = required();

// Without the isRequired flag of required(), a label gets no asterisk next to its drawn text.
export const validateRequired: Validator = (value, values) =>
  checkRequired(value, values);
