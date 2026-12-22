import { limit, readCart, summarize } from './cart.js';

const main = document.querySelector('main');
const notice = document.querySelector('#notice');
const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const price = (cents) => money.format(cents / 100);
const storageKey = 'portfolio.cart.v1';
let stores, cart, timer, challenge;
let leaveCheckout = () => {};

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function link(hash, className, ...children) {
  const node = element('a', className, ...children);
  node.href = '#' + hash;
  return node;
}

function button(label, className, action) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function image(item) {
  const node = element('img', '');
  node.src = '/catalog/' + item.slug + '.webp';
  node.alt = '';
  return node;
}

function change(product, quantity) {
  if (quantity > limit || quantity < 0) return;
  if (quantity) cart.set(product.slug, quantity);
  else cart.delete(product.slug);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(cart)));
  } catch {
    // Browsers with storage disabled can still try the entire flow.
  }
  document.querySelector('#count').textContent = summarize(stores, cart).count;
}

function marketplace() {
  const heading = element(
    'section',
    'hero',
    element('p', 'eyebrow', 'The Atlantic collection'),
    element('h1', '', 'Shop the coast'),
    element(
      'p',
      '',
      'Discover coffee, ceramics and everyday goods from three independent sample shops.'
    )
  );
  const grid = element('section', 'grid');
  for (const store of stores) {
    const card = link(
      'shop/' + store.slug,
      'card shop',
      image(store),
      element(
        'div',
        'copy',
        element('p', 'eyebrow', store.city + ', ' + store.province),
        element('h2', '', store.name),
        element('p', '', store.description),
        element('span', 'accent', 'Explore shop →')
      )
    );
    grid.append(card);
  }
  main.append(heading, grid);
}

function collection(store) {
  const grid = element('section', 'grid');
  for (const item of store.products) {
    const add = button('Add to cart', 'primary', () => {
      change(item, (cart.get(item.slug) || 0) + 1);
      notice.replaceChildren(item.name + ' added. ', link('cart', '', 'View cart →'));
      clearTimeout(timer);
      timer = setTimeout(() => notice.replaceChildren(), 4000);
      refresh();
    });
    function refresh() {
      add.disabled = cart.get(item.slug) === limit;
      add.textContent = add.disabled ? 'Limit reached' : 'Add to cart';
      add.setAttribute('aria-label', add.textContent + ' · ' + item.name);
    }
    refresh();
    grid.append(
      element(
        'article',
        'card product',
        image(item),
        element(
          'div',
          'copy',
          element('p', 'eyebrow', item.tag),
          element('h2', '', item.name),
          element('p', '', item.description),
          element('div', 'row', element('strong', '', price(item.cents)), add)
        )
      )
    );
  }
  main.append(
    link('shops', 'accent', '← All shops'),
    element('h1', '', store.name),
    element('p', 'intro', store.description + ' Prices in CAD.'),
    grid
  );
}

function controls(item) {
  const quantity = cart.get(item.slug);
  const control = element('div', 'controls');
  for (const delta of [-1, 1]) {
    const label = delta < 0 ? 'Decrease' : 'Increase';
    const adjust = button(delta < 0 ? '−' : '+', '', () => {
      change(item, quantity + delta);
      render(false);
      document.getElementById(adjust.id)?.focus();
    });
    adjust.id = label + '-' + item.slug;
    adjust.setAttribute('aria-label', label + ' quantity of ' + item.name);
    adjust.disabled = delta > 0 && quantity === limit;
    if (delta > 0) control.append(String(quantity));
    control.append(adjust);
  }
  return control;
}

function basket(checking) {
  const { groups, total } = summarize(stores, cart);
  main.append(
    link(checking ? 'cart' : 'shops', 'accent', checking ? '← Edit cart' : '← Keep shopping'),
    element('h1', '', checking ? 'Simulated checkout' : 'Your cart')
  );
  if (!groups.length) return main.append(element('p', '', 'Your cart is empty.'));
  const list = element('section', 'basket');
  for (const { store, items, subtotal } of groups) {
    const group = element('section', 'panel', element('h2', '', store.name));
    for (const item of items) {
      const quantity = cart.get(item.slug);
      group.append(
        element(
          'div',
          'item',
          image(item),
          element(
            'div',
            '',
            element('strong', '', item.name),
            element('p', '', price(item.cents) + ' each')
          ),
          checking ? element('span', '', '× ' + quantity) : controls(item),
          element('strong', '', price(quantity * item.cents))
        )
      );
    }
    group.append(element('div', 'row', 'Shop subtotal', element('strong', '', price(subtotal))));
    list.append(group);
  }
  const summary = element(
    'section',
    'panel summary',
    element('h2', 'row', 'Total · CAD', element('span', '', price(total))),
    element(
      'p',
      '',
      'This demo uses sample prices. No tax, shipping or payment details are required.'
    )
  );
  main.append(element('div', 'columns', list, summary));
  if (checking) leaveCheckout = prepareCheckout(summary, total);
  else summary.append(link('checkout', 'primary', 'Try checkout →'));
}

async function json(path) {
  const response = await fetch(path, { credentials: 'same-origin', redirect: 'error' });
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

async function loadChallenge() {
  const { siteKey } = await json('/settings.json');
  if (!window.turnstile) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timeout = setTimeout(() => {
        script.remove();
        reject(new Error('Challenge timed out'));
      }, 15000);
      script.addEventListener('load', () => {
        clearTimeout(timeout);
        resolve();
      });
      script.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('Challenge unavailable'));
      });
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      document.head.append(script);
    });
  }
  return siteKey;
}

function prepareCheckout(summary, total) {
  const controller = new AbortController();
  const { signal } = controller;
  const widget = element('div', '');
  const status = element('p', '', 'Loading security check…');
  status.setAttribute('role', 'status');
  let widgetId, token;
  function failed(message) {
    token = undefined;
    submit.disabled = true;
    status.textContent = message;
    retry.hidden = false;
  }
  const retry = button('Try again', 'accent', () => render(false));
  retry.hidden = true;
  const submit = button('Simulate order', 'primary', async () => {
    if (!token) return;
    submit.disabled = true;
    status.textContent = 'Checking…';
    const body = token;
    token = undefined;
    try {
      const response = await fetch('/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        signal,
        credentials: 'same-origin',
        redirect: 'error',
      });
      if (signal.aborted) return;
      if (response.status !== 204) {
        failed(
          response.status === 429
            ? 'Too many attempts. Wait a minute and try again.'
            : 'Verification failed. Please retry.'
        );
        return;
      }
      leaveCheckout();
      cart.clear();
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* In-memory only. */
      }
      document.querySelector('#count').textContent = '0';
      history.replaceState(null, '', '#complete');
      main.replaceChildren(
        element(
          'section',
          'hero',
          element('p', 'eyebrow', 'Demo complete'),
          element('h1', '', 'Checkout simulated'),
          element('p', '', price(total) + ' CAD in sample goods. No charge or order was created.'),
          link('shops', 'primary', 'Explore more shops')
        )
      );
      document.title = 'Checkout simulated · EcomSaaS';
      main.focus();
    } catch {
      if (!signal.aborted) failed('Could not verify. Please retry.');
    }
  });
  submit.disabled = true;
  summary.append(widget, status, retry, submit);
  challenge ??= loadChallenge();
  challenge
    .then((sitekey) => {
      if (signal.aborted) return;
      status.textContent = 'Complete the security check to continue.';
      widgetId = window.turnstile.render(widget, {
        sitekey,
        action: 'portfolio_checkout',
        size: widget.clientWidth < 300 ? 'compact' : 'flexible',
        retry: 'never',
        callback(value) {
          if (signal.aborted) return;
          token = value;
          submit.disabled = false;
          status.textContent = 'Ready to simulate checkout.';
        },
        'expired-callback': () => failed('Security check expired. Please retry.'),
        'error-callback': () => failed('Security check unavailable. Please retry.'),
      });
    })
    .catch(() => {
      challenge = undefined;
      if (!signal.aborted) failed('Security check unavailable. Please retry.');
    });
  return () => {
    controller.abort();
    if (widgetId !== undefined) window.turnstile.remove(widgetId);
    leaveCheckout = () => {};
  };
}

function render(resetFocus) {
  leaveCheckout();
  notice.replaceChildren();
  main.replaceChildren();
  const route = location.hash.slice(1);
  const store = stores.find(({ slug }) => route === 'shop/' + slug);
  if (store) collection(store);
  else if (route === 'cart' || route === 'checkout') basket(route === 'checkout' && cart.size > 0);
  else marketplace();
  document.title = main.querySelector('h1').textContent + ' · EcomSaaS';
  if (resetFocus) {
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

async function start() {
  stores = await json('/catalog.json');
  let saved;
  try {
    saved = sessionStorage.getItem(storageKey);
  } catch {
    /* In-memory only. */
  }
  cart = readCart(
    stores.flatMap((store) => store.products),
    saved
  );
  document.querySelector('#count').textContent = summarize(stores, cart).count;
  window.addEventListener('hashchange', () => render(true));
  render(false);
}

start().catch(() => {
  main.textContent = 'The demo is temporarily unavailable. Please refresh in a minute.';
});
