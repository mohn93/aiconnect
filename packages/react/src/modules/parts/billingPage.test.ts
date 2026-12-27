import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { PlanAccess } from '@tensorpass/aiconnect';
import { openBillingPage } from './billingPage.ts';

const BILLING = 'https://tensorpass.app/billing?view=subscribe&plan=pro';

interface FakeWindow {
  calls: string[];
  location: { href: string };
  opener: unknown;
  open: () => FakeWindow | null;
  stop: () => void;
  close: () => void;
}

function fakeWindow(name: string, calls: string[]): FakeWindow {
  return {
    calls,
    location: { href: 'about:blank' },
    set opener(value: unknown) {
      calls.push(`${name}.opener=${String(value)}`);
    },
    get opener() {
      return undefined;
    },
    open: () => null,
    stop: () => void calls.push(`${name}.stop`),
    close: () => void calls.push(`${name}.close`),
  };
}

// A page whose `window.open` answers with `opened`: a new tab, the page itself (Android's WebView without
// several windows) or null (a blocked popup). `location.assign` takes the page itself somewhere.
function page(opened: 'tab' | 'self' | 'blocked') {
  const calls: string[] = [];
  const shop = fakeWindow('shop', calls);
  const tab = fakeWindow('tab', calls);
  shop.open = () => (opened === 'tab' ? tab : opened === 'self' ? shop : null);
  Object.assign(globalThis, {
    window: shop,
    location: { assign: (url: string) => void calls.push(`shop.assign ${url}`) },
  });
  return { calls, shop, tab };
}

// TensorPass's billing read, which writes its request in `calls` so a test sees what ran before it.
function billing(calls: string[] = []) {
  const reply = Promise.withResolvers<string>();
  const access = {
    billingPage: (plan: string) => {
      calls.push(`billingPage ${plan}`);
      return reply.promise;
    },
  } as unknown as PlanAccess;
  return { access, reply };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'location');
});

test('a new tab loses its opener and goes to the billing page once TensorPass gives it', async () => {
  const { calls, tab } = page('tab');
  const { access, reply } = billing();
  const opening = openBillingPage(access, 'pro');
  assert.deepEqual(calls, ['tab.opener=null']);
  reply.resolve(BILLING);
  await opening;
  assert.equal(tab.location.href, BILLING);
  assert.deepEqual(calls, ['tab.opener=null']);
});

test('a new tab is closed when the billing page cannot be read', async () => {
  const { calls } = page('tab');
  const { access, reply } = billing();
  const opening = openBillingPage(access, 'pro');
  reply.reject(new Error('offline'));
  await assert.rejects(opening, /offline/);
  assert.deepEqual(calls, ['tab.opener=null', 'tab.close']);
});

test('a blocked tab sends the page itself to the billing page', async () => {
  const { calls } = page('blocked');
  const { access, reply } = billing();
  const opening = openBillingPage(access, 'pro');
  reply.resolve(BILLING);
  await opening;
  assert.deepEqual(calls, [`shop.assign ${BILLING}`]);
});

test('in a WebView that opens no window, the blank page is stopped at once and the shop goes to billing', async () => {
  const { calls, shop } = page('self');
  const { access, reply } = billing(calls);
  const opening = openBillingPage(access, 'pro');
  assert.deepEqual(calls, ['shop.stop', 'billingPage pro'], 'the blank page is stopped before TensorPass is asked');
  reply.resolve(BILLING);
  await opening;
  assert.deepEqual(calls, ['shop.stop', 'billingPage pro', `shop.assign ${BILLING}`]);
  assert.equal(shop.location.href, 'about:blank', 'the shop is not treated as the new tab');
});

test('in a WebView that opens no window, a failed billing read leaves the shop open', async () => {
  const { calls } = page('self');
  const { access, reply } = billing(calls);
  const opening = openBillingPage(access, 'pro');
  reply.reject(new Error('offline'));
  await assert.rejects(opening, /offline/);
  assert.deepEqual(calls, ['shop.stop', 'billingPage pro'], 'the shop is neither closed nor sent anywhere');
});

// A Flutter WebView's user agent: webview_flutter turns several windows on for every WebView it creates.
const FLUTTER_WEBVIEW = 'Mozilla/5.0 (Linux; Android 12; DE2118 Build/SKQ1.210216.001; wv) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Version/4.0 Chrome/159.0.8154.107 Mobile Safari/537.36';

test('an Android web view that opens windows sends the page itself to the billing page and opens no tab', async () => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: FLUTTER_WEBVIEW }, configurable: true });
  try {
    const { calls, shop, tab } = page('tab');
    shop.open = () => {
      calls.push('shop.open');
      return tab;
    };
    const { access, reply } = billing(calls);
    const opening = openBillingPage(access, 'pro');
    reply.resolve(BILLING);
    await opening;
    assert.deepEqual(calls, ['billingPage pro', `shop.assign ${BILLING}`], 'no tab is opened for the checkout');
    assert.equal(tab.location.href, 'about:blank');
  } finally {
    Object.defineProperty(globalThis, 'navigator', navigator!);
  }
});

const NAVIGATOR = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;

afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', NAVIGATOR);
});

// A page in the browser of these signals, whose `window.open` answers with `opened` and writes itself in `calls`.
function pageIn(signals: object, opened: 'tab' | 'blocked') {
  Object.defineProperty(globalThis, 'navigator', { value: signals, configurable: true });
  const { calls, shop, tab } = page(opened);
  shop.open = () => {
    calls.push('shop.open');
    return opened === 'tab' ? tab : null;
  };
  return { calls, tab };
}

const webKit = (device: string) => `Mozilla/5.0 (${device}) AppleWebKit/605.1.15 (KHTML, like Gecko)`;
const IPHONE = webKit('iPhone; CPU iPhone OS 18_7 like Mac OS X');
const IPAD_AS_MAC = webKit('Macintosh; Intel Mac OS X 10_15_7');

// `window.open` answers null in these web views, after the app replaced the page.
test('a web view of an iPhone or iPad app sends the page itself to the billing page and opens no tab', async () => {
  const webViews = [
    { userAgent: `${IPHONE} Mobile/15E148`, maxTouchPoints: 5 },
    { userAgent: `${IPHONE} Mobile/24A437 Instagram 459.0.0.32.64 (iPhone13,3; iOS 27_0) Safari/604.1` },
    { userAgent: `${webKit('iPad; CPU OS 18_7 like Mac OS X')} Mobile/15E148`, maxTouchPoints: 5 },
    { userAgent: IPAD_AS_MAC, maxTouchPoints: 5 },
  ];
  for (const signals of webViews) {
    const { calls } = pageIn(signals, 'blocked');
    const { access, reply } = billing(calls);
    const opening = openBillingPage(access, 'pro');
    reply.resolve(BILLING);
    await opening;
    assert.deepEqual(calls, ['billingPage pro', `shop.assign ${BILLING}`], signals.userAgent);
  }
});

test('in a web view of an iPhone app, a failed billing read leaves the shop open', async () => {
  const { calls } = pageIn({ userAgent: `${IPHONE} Mobile/15E148`, maxTouchPoints: 5 }, 'blocked');
  const { access, reply } = billing(calls);
  const opening = openBillingPage(access, 'pro');
  reply.reject(new Error('offline'));
  await assert.rejects(opening, /offline/);
  assert.deepEqual(calls, ['billingPage pro'], 'the shop is neither replaced nor sent anywhere');
});

test('a browser on an iPhone, an iPad or a Mac keeps its billing tab', async () => {
  const safari = 'Version/26.0 Mobile/15E148 Safari/604.1';
  const browsers = [
    { userAgent: `${IPHONE} ${safari}`, maxTouchPoints: 5 },
    { userAgent: `${IPAD_AS_MAC} Version/26.0 Safari/605.1.15`, maxTouchPoints: 5 },
    { userAgent: `${IPAD_AS_MAC} Version/26.0 Safari/605.1.15`, maxTouchPoints: 0 },
    { userAgent: IPAD_AS_MAC, maxTouchPoints: 0 },
    { userAgent: `${IPHONE} CriOS/150.0.7871.51 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 },
    { userAgent: `${IPHONE} FxiOS/150.0 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 },
    { userAgent: `${IPHONE} EdgiOS/150.0.0.0 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 },
    { userAgent: `${IPHONE} ${safari} Brave`, maxTouchPoints: 5 },
    { userAgent: `${IPHONE} Mobile/15E148`, maxTouchPoints: 5, brave: {} },
  ];
  for (const signals of browsers) {
    const { calls, tab } = pageIn(signals, 'tab');
    const { access, reply } = billing(calls);
    const opening = openBillingPage(access, 'pro');
    reply.resolve(BILLING);
    await opening;
    assert.deepEqual(calls, ['shop.open', 'tab.opener=null', 'billingPage pro'], signals.userAgent);
    assert.equal(tab.location.href, BILLING);
  }
});
