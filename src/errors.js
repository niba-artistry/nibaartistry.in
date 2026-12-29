'use strict';

class ApiError extends Error {
  constructor(status, message, code = 'REQUEST_FAILED', details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

class SlotUnavailableError extends ApiError {
  constructor(message = 'That time is no longer available. Please choose another slot.') {
    super(409, message, 'SLOT_UNAVAILABLE');
    this.name = 'SlotUnavailableError';
  }
}

class HoldExpiredError extends ApiError {
  constructor(message = 'Your 15-minute hold has expired. Please choose a time again.') {
    super(409, message, 'HOLD_EXPIRED');
    this.name = 'HoldExpiredError';
  }
}

class PaymentWindowClosedError extends ApiError {
  constructor(message = 'This booking can no longer be paid online. Please contact the studio.') {
    super(409, message, 'PAYMENT_WINDOW_CLOSED');
    this.name = 'PaymentWindowClosedError';
  }
}

module.exports = {
  ApiError,
  SlotUnavailableError,
  HoldExpiredError,
  PaymentWindowClosedError
};
