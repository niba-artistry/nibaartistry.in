'use strict';

const { z } = require('zod');
const { isValidDate } = require('./time');

const serviceSlug = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9-]+$/, 'Invalid service.');

const dateString = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD.')
  .refine(isValidDate, 'That date does not exist.');

const startMin = z.coerce.number().int().min(0).max(24 * 60 - 1);

const customer = z
  .object({
    name: z.string().trim().min(2, 'Please enter your full name.').max(80),
    email: z.string().trim().toLowerCase().email('Please enter a valid email address.').max(160),
    phone: z
      .string()
      .trim()
      .min(7, 'Please enter a valid phone number.')
      .max(20)
      .regex(/^[0-9+\-()\s]+$/, 'Phone numbers may only contain digits, spaces and + - ( ).'),
    locationType: z.enum(['studio', 'on-location']),
    address: z.string().trim().max(300).optional().default(''),
    notes: z.string().trim().max(600).optional().default('')
  })
  .superRefine((value, ctx) => {
    if (value.locationType === 'on-location' && value.address.length < 6) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['address'],
        message: 'Please add the address where the artist should meet you.'
      });
    }
  });

const bookingBody = z.object({
  serviceSlug,
  date: dateString,
  startMin,
  customer
});

const availabilityQuery = z.object({
  service: serviceSlug,
  date: dateString,
  startMin
});

const serviceQuery = z.object({
  service: serviceSlug
});

const dayQuery = z.object({
  service: serviceSlug,
  date: dateString
});

const monthQuery = z.object({
  service: serviceSlug,
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12)
});

const contactBody = z.object({
  name: z.string().trim().min(2, 'Please enter your name.').max(80),
  email: z.string().trim().toLowerCase().email('Please enter a valid email address.').max(160),
  phone: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  message: z.string().trim().min(10, 'Please add a little more detail.').max(2000)
});

const sandboxPaymentBody = z.object({
  reference: z.string().trim().min(5).max(32),
  method: z.enum(['upi', 'card', 'netbanking'])
});

const razorpayVerifyBody = z.object({
  reference: z.string().trim().min(5).max(32),
  razorpay_order_id: z.string().trim().min(5).max(120),
  razorpay_payment_id: z.string().trim().min(5).max(120),
  razorpay_signature: z.string().trim().min(10).max(200)
});

const razorpayOrderBody = z.object({
  reference: z.string().trim().min(5).max(32)
});

const loginBody = z.object({
  password: z.string().min(1).max(200)
});

const adminStatusBody = z.object({
  status: z.enum(['confirmed', 'cancelled', 'completed', 'needs_review'])
});

const blockedTimeBody = z
  .object({
    date: dateString,
    allDay: z.boolean().optional().default(false),
    startTime: z.string().trim().optional().default(''),
    endTime: z.string().trim().optional().default(''),
    reason: z.string().trim().max(150).optional().default('')
  })
  .superRefine((value, ctx) => {
    if (!value.allDay) {
      if (!/^\d{2}:\d{2}$/.test(value.startTime) || !/^\d{2}:\d{2}$/.test(value.endTime)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['startTime'],
          message: 'Choose a start and end time.'
        });
      }
    }
  });

const serviceUpdateBody = z.object({
  price: z.coerce.number().int().min(0).max(500000),
  depositPercent: z.coerce.number().int().min(0).max(100),
  active: z.boolean().optional()
});

module.exports = {
  bookingBody,
  availabilityQuery,
  serviceQuery,
  dayQuery,
  monthQuery,
  contactBody,
  sandboxPaymentBody,
  razorpayVerifyBody,
  razorpayOrderBody,
  loginBody,
  adminStatusBody,
  blockedTimeBody,
  serviceUpdateBody
};
