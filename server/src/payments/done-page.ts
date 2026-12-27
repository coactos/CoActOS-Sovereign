/** Shown after Stripe's payment page, often in the phone's browser next to the app. */
import { PUBLIC_ICON, PUBLIC_STYLE } from '../public-style.js';

export function renderPaymentDonePage(finished: boolean): string {
  const [title, words] = finished
    ? ['Thank you', 'Go back to CoActOS. Your payment shows there as soon as Stripe confirms it, usually within a minute.']
    : ['Nothing was paid', 'You left the payment page. Go back to CoActOS to try again, or leave it.'];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${PUBLIC_ICON}<style>${PUBLIC_STYLE}</style></head>
<body><main><h1>${title}</h1><p>${words}</p><p><a class="cta" href="/spaces">Open CoActOS in this browser</a></p></main></body></html>`;
}
