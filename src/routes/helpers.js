'use strict';

const { ApiError } = require('../errors');

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.flatten();
    const firstMessage =
      details.formErrors?.[0] ||
      Object.values(details.fieldErrors || {})
        .flat()
        .filter(Boolean)[0] ||
      'Please check the details you entered.';
    throw new ApiError(400, firstMessage, 'VALIDATION_ERROR', details);
  }
  return result.data;
}

module.exports = { asyncHandler, parse };
