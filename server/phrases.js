export const examples = {
  location: [
    'where is my order',
    'where is the rider',
    'show live location',
    'what is the status',
    'track my food',
    'when will it arrive',
    'how long until delivery',
    'eta time',
    'order kahan hai'
  ],
  delay: [
    'why is it late',
    'why is my food delayed',
    'what is the delay reason',
    'taking too long',
    'order still not arrived',
    'why is my rider slow',
    'what went wrong',
    'itna late kyun hai'
  ]
}
export const messages = {
  CLOSED: 'This order is closed.',
  PAYMENT_PENDING: 'Payment has not been confirmed.',
  RESTAURANT_CONFIRMATION: 'The restaurant has not yet accepted the paid order.',
  PREPARATION: 'The restaurant has not marked it ready after 20 minutes.',
  LOCATION_STALE: 'The last rider ping is at least a minute old.',
  WAITING_FOR_RIDER: 'The order has been ready for at least 30 seconds with no rider assigned.',
  PICKUP_PENDING: 'Pickup is still pending at least 10 minutes after assignment.',
  LONG_TRANSIT: 'It has been in transit for at least 30 minutes. The cause is unknown.',
  NO_CONFIRMED_DELAY: 'There is no confirmed delay in the order data.'
}
