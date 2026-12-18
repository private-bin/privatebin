import { createPaste, expect, test, tinyPng } from './fixtures';

test('code paste with QR code, highlighting and nested comments', async ({ page, browser }) => {
  const code = 'fn main() {\n    let greeting = "xin chào";\n    println!("{greeting}, PrivateBin!");\n}\n';
  const url = await createPaste(page, { text: code, format: 'Code', discussion: true });
  expect(url).toMatch(/\?[0-9a-f]{16}#[1-9A-HJ-NP-Za-km-z]{40,}$/);

  await page.getByRole('button', { name: 'Show QR code' }).click();
  await expect(page.locator('.qr svg path')).toHaveCount(1);

  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.locator('.code__line')).toHaveCount(4);
  await expect(page.locator('.code [class^=hljs]').first()).toBeVisible();

  await page.fill('#nick', 'lan');
  await page.fill('#comment', 'Bình luận đầu tiên');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment__text', { hasText: 'Bình luận đầu tiên' })).toBeVisible();
  await page.getByRole('button', { name: 'Reply' }).first().click();
  await page.fill('#comment', 'A reply');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment-children .comment__text', { hasText: 'A reply' })).toBeVisible();

  // A different browser profile decrypts the paste and the comments from the link alone.
  const other = await (await browser.newContext({ colorScheme: 'dark' })).newPage();
  await other.goto(url);
  await expect(other.locator('.comment__text', { hasText: 'A reply' })).toBeVisible();
  await expect(other.locator('.code__line')).toHaveCount(4);
});

test('theme toggle cycles system, light and dark, and persists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: /Theme: system.*Switch to light/ }).click();
  await page.getByRole('button', { name: /Theme: light.*Switch to dark/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: /Theme: dark.*Switch to system/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => localStorage.getItem('pb-theme'))).toBeNull();
});

test('markdown is sanitized and image attachments are previewed', async ({ page }) => {
  const url = await createPaste(page, {
    // No event-handler attributes in the payload: Chrome reports a CSP violation as soon as DOMPurify's
    // inert parser sees one, even though it never runs and is stripped from the output.
    text: '# Title\n\n- **bold** item\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](https://example.com)',
    format: 'Markdown',
    file: tinyPng,
  });
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('.markdown h1')).toHaveText('Title');
  await expect(page.locator('.markdown strong')).toHaveCount(1);
  await expect(page.locator('.markdown script')).toHaveCount(0);
  await expect(page.locator('.markdown a[href^="javascript:"]')).toHaveCount(0);
  await expect(page.locator('.markdown a[href="https://example.com"]')).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await expect(page.locator('.attachment__preview img')).toHaveCount(1);
});

test('password gate rejects a wrong password and accepts the right one', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'top secret', password: 'mật khẩu' });
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(url);
  await reader.fill('#pw', 'wrong');
  await reader.getByRole('button', { name: 'Decrypt' }).click();
  await expect(reader.locator('#pw-error')).toBeVisible();
  await reader.fill('#pw', 'mật khẩu');
  await reader.getByRole('button', { name: 'Decrypt' }).click();
  await expect(reader.locator('.content__plain')).toHaveText('top secret');
});

test('a generated password is shown once and opens the paste', async ({ page, browser }) => {
  await page.goto('/');
  await page.fill('#paste-text', 'generated secret');
  const field = page.locator('#password');
  await expect(field).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Generate a random password' }).click();
  await expect(field).toHaveAttribute('type', 'text');
  const generated = await field.inputValue();
  expect(generated).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(field).toHaveAttribute('type', 'password');

  await page.getByRole('button', { name: /Encrypt & create link/ }).click();
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.secret-value')).not.toContainText(generated);
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.locator('.secret-value')).toHaveText(generated);
  const url = (await page.locator('.share-url').innerText()).replace(/\s/g, '');
  expect(url).not.toContain(generated);

  const reader = await (await browser.newContext()).newPage();
  await reader.goto(url);
  await reader.fill('#pw', generated);
  await reader.getByRole('button', { name: 'Decrypt' }).click();
  await expect(reader.locator('.content__plain')).toHaveText('generated secret');
});

test('burn after reading can be opened exactly once', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'read me once', burn: true });
  expect(url).toContain('#-');
  await expect(page.getByRole('button', { name: 'Open paste' })).toHaveCount(0);

  const first = await (await browser.newContext()).newPage();
  await first.goto(url);
  await expect(first.getByRole('heading', { name: 'This paste can be read only once' })).toBeVisible();
  await first.getByRole('button', { name: 'Open and delete' }).click();
  await expect(first.locator('.content__plain')).toHaveText('read me once');
  await expect(first.locator('.callout--warn')).toHaveCount(1);
  await first.reload();
  await expect(first.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();

  const second = await (await browser.newContext()).newPage();
  await second.goto(url);
  await second.getByRole('button', { name: 'Open and delete' }).click();
  await expect(second.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();
});

test('delete link removes the paste', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'delete me' });
  await page.getByRole('button', { name: 'Delete now' }).click();
  await page.getByRole('button', { name: 'Click again to delete' }).click();
  await expect(page.getByRole('heading', { name: 'The paste was deleted' })).toBeVisible();

  const reader = await (await browser.newContext()).newPage();
  await reader.goto(url);
  await expect(reader.getByRole('heading', { name: 'This paste is gone' })).toBeVisible();
});

test('link without key shows an explanation', async ({ page }) => {
  const url = await createPaste(page, { text: 'no key' });
  await page.goto(url.split('#')[0]);
  await expect(page.getByRole('heading', { name: 'This link has no key' })).toBeVisible();
});

test('empty paste is rejected client-side', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Encrypt & create link/ }).click();
  await expect(page.locator('.callout--danger')).toContainText('Write something');
});

test('entry assets carry subresource integrity', async ({ page }) => {
  await page.goto('/');
  const integrity = await page.locator('script[src^="/assets/"], link[rel=stylesheet]').evaluateAll((els) => els.map((e) => e.getAttribute('integrity')));
  expect(integrity).toHaveLength(3);
  for (const value of integrity) expect(value).toMatch(/^sha384-/);
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('create page has no horizontal overflow', async ({ page }) => {
    await page.goto('/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  });
});

test('HTML attachments download as opaque files instead of running in the app origin', async ({ page }) => {
  const url = await createPaste(page, {
    text: 'see attachment',
    file: { name: 'report.html', mimeType: 'text/html', buffer: Buffer.from('<script>document.title="PWNED"</script>') },
  });
  await page.goto('about:blank');
  await page.goto(url);
  const link = page.getByRole('link', { name: 'Download' });
  await expect(link).toHaveAttribute('download', 'report.html');
  // The attack: open the attachment link in a new tab. It must download, not render.
  const href = (await link.getAttribute('href'))!;
  const tab = await page.context().newPage();
  const download = tab.waitForEvent('download');
  await tab.goto(href).catch(() => {}); // navigation is aborted by the download
  await download;
  expect(await tab.title()).not.toBe('PWNED');
});

test('markdown cannot embed SVG links or reuse app classes', async ({ page }) => {
  const url = await createPaste(page, {
    text: '<svg><a href="#-1111"><text y="20">click</text></a></svg>\n\n<div class="toast" id="comment">fake</div>',
    format: 'Markdown',
  });
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('.markdown')).toContainText('fake');
  await expect(page.locator('.markdown svg')).toHaveCount(0);
  await expect(page.locator('.markdown [class], .markdown [id]')).toHaveCount(0);
});

test('delete links ask for confirmation first', async ({ page, browser }) => {
  await createPaste(page, { text: 'delete via link' });
  const deleteUrl = await page.locator('.share-url ~ *, .mono').filter({ hasText: 'deletetoken=' }).first().innerText();
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(deleteUrl.trim());
  await expect(visitor.getByRole('heading', { name: 'Delete this paste?' })).toBeVisible();
  await visitor.getByRole('button', { name: 'Delete paste' }).click();
  await expect(visitor.getByRole('heading', { name: 'The paste was deleted' })).toBeVisible();
});

test('theme toggle follows system theme changes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Theme: system \(light\)/ })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: /Theme: system \(dark\)/ })).toBeVisible();
});

test('footer links to the source repository', async ({ page }) => {
  await page.goto('/');
  const link = page.getByRole('contentinfo').getByRole('link', { name: 'Source on GitHub' });
  await expect(link).toHaveAttribute('href', 'https://github.com/private-bin/privatebin');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('a reader who cannot reach the server is told so, and can retry', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'still here' });
  const reader = await (await browser.newContext()).newPage();
  // Fail only the API call, not the page itself.
  await reader.route(/\?[0-9a-f]{16}$/, (route) => (route.request().resourceType() === 'fetch' ? route.abort('internetdisconnected') : route.continue()));
  await reader.goto(url);
  await expect(reader.getByRole('heading', { name: 'Can’t reach the server' })).toBeVisible();
  await reader.unroute(/\?[0-9a-f]{16}$/);
  await reader.getByRole('button', { name: 'Try again' }).click();
  await expect(reader.locator('.content__plain')).toHaveText('still here');
});

test('burn + password warns that the paste is already deleted', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'once, with a password', burn: true, password: 'pw' });
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(url);
  await reader.getByRole('button', { name: 'Open and delete' }).click();
  await expect(reader.getByText('Already deleted from the server.')).toBeVisible();
  await reader.fill('#pw', 'pw');
  await reader.getByRole('button', { name: 'Decrypt' }).click();
  await expect(reader.locator('.content__plain')).toHaveText('once, with a password');
});

test('a link with a mangled paste ID says it is incomplete', async ({ page }) => {
  await page.goto('/?2e77dab4e98#7kvp7HgdNCAjKd8CbwabRAPhX8yCKkohq2rBLghcnC7N');
  await expect(page.getByRole('heading', { name: 'This link looks incomplete' })).toBeVisible();
  await page.goto('/?pasteid=xyz&deletetoken=abc');
  await expect(page.getByRole('heading', { name: 'This link looks incomplete' })).toBeVisible();
});

test('the nickname is kept between comments and the new comment gets focus', async ({ page }) => {
  await createPaste(page, { text: 'talk', discussion: true });
  await page.getByRole('button', { name: 'Open paste' }).click();
  await page.fill('#nick', 'mai');
  await page.fill('#comment', 'first');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.comment__text', { hasText: 'first' })).toBeVisible();
  await expect(page.locator('#nick')).toHaveValue('mai');
  await expect(page.locator('.comment', { hasText: 'first' })).toBeFocused();
});

test('delete now disarms itself, and burn details mention the expiry', async ({ page }) => {
  await createPaste(page, { text: 'x', burn: true });
  await expect(page.locator('.details')).toContainText('After first read, or in 1 week if never opened');
  await page.getByRole('button', { name: 'Delete now' }).click();
  await expect(page.getByRole('button', { name: 'Click again to delete' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Delete now' })).toBeVisible();
});

test('format buttons and tabs work with the arrow keys', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Plain text' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Code' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Code' })).toBeFocused();
  await page.getByRole('tab', { name: 'Write' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Preview' })).toHaveAttribute('aria-selected', 'true');
});

test('a cut-off key is rejected before the paste is fetched; a wrong key asks for a password', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'keyed', burn: true });
  const [base, key] = url.split('#-');
  const reader = await (await browser.newContext()).newPage();
  let fetched = false;
  reader.on('request', (r) => {
    if (r.resourceType() === 'fetch') fetched = true;
  });
  await reader.goto(`${base}#-${key.slice(0, 20)}`);
  await expect(reader.getByRole('heading', { name: 'Could not decrypt this paste' })).toBeVisible();
  expect(fetched).toBe(false); // the burn paste is still there

  // Same length, different key: indistinguishable from a password-protected paste.
  const wrong = key.slice(0, 10) + (key[10] === 'z' ? 'y' : 'z') + key.slice(11);
  await reader.goto(`${base}#-${wrong}`);
  await reader.getByRole('button', { name: 'Open and delete' }).click();
  await expect(reader.getByRole('heading', { name: 'Enter the password' })).toBeVisible();
  await expect(reader.getByText('the link you opened is probably incomplete or altered')).toBeVisible();
});

test('the header link asks before discarding a draft', async ({ page }) => {
  await page.goto('/');
  await page.fill('#paste-text', 'unsaved draft');
  page.once('dialog', (d) => void d.dismiss());
  await page.getByRole('link', { name: 'New paste' }).click();
  await expect(page.locator('#paste-text')).toHaveValue('unsaved draft');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('link', { name: 'New paste' }).click();
  await expect(page.locator('#paste-text')).toHaveValue('');
});

test('going back from an opened burn paste asks first and keeps the content', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'only copy', burn: true });
  const reader = await (await browser.newContext()).newPage();
  await reader.goto('/');
  await reader.goto(url);
  await reader.getByRole('button', { name: 'Open and delete' }).click();
  await expect(reader.locator('.content__plain')).toHaveText('only copy');
  const asked = reader.waitForEvent('dialog').then(async (d) => {
    const message = d.message();
    await d.dismiss();
    return message;
  });
  await reader.evaluate(() => history.pushState(null, '', '/'));
  await reader.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
  expect(await asked).toContain('gone for good');
  await expect(reader.locator('.content__plain')).toHaveText('only copy');
  expect(reader.url()).toBe(url.replace('#-', '#'));
});

test('closing the link-ready screen warns until a link is copied', async ({ page }) => {
  await createPaste(page, { text: 'keep the link' });
  await expect(page.getByText('Shown only once:')).toBeVisible();
  const prompted = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await prompted;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.accept();
});

test('copying the link lifts the leave warning', async ({ page }) => {
  await createPaste(page, { text: 'copied' });
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  let prompted = false;
  page.on('dialog', (d) => {
    prompted = true;
    void d.accept();
  });
  await page.getByRole('link', { name: 'New paste' }).click();
  await expect(page.getByRole('heading', { name: 'New paste' })).toBeVisible();
  expect(prompted).toBe(false);
});

test('pasting rich text with an image keeps the text; pasting only an image attaches it', async ({ page }) => {
  await page.goto('/');
  const paste = (withText: boolean) =>
    page.evaluate((withText) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }));
      if (withText) {
        data.setData('text/plain', 'A1\tB1');
        data.setData('text/html', '<table><tr><td>A1</td><td>B1</td></tr></table>');
      }
      const event = new ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true });
      document.querySelector('#paste-text')!.dispatchEvent(event);
      return event.defaultPrevented;
    }, withText);
  expect(await paste(true)).toBe(false);
  await expect(page.locator('.dropzone__file')).toHaveCount(0);
  expect(await paste(false)).toBe(true);
  await expect(page.locator('.dropzone__file')).toContainText('image.png');
});

test('a comment submitted twice in a row is posted once', async ({ page }) => {
  await createPaste(page, { text: 'no duplicates', discussion: true });
  await page.getByRole('button', { name: 'Open paste' }).click();
  await page.fill('#comment', 'just once');
  await page.locator('#comment').press('Control+Enter');
  await page.locator('#comment').press('Control+Enter');
  await expect(page.locator('.comment__text', { hasText: 'just once' })).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.comment__text', { hasText: 'just once' })).toHaveCount(1);
});

test('large code pastes are numbered in chunks and still highlighted', async ({ page }) => {
  const lines = Array.from({ length: 1234 }, (_, i) => `const value${i} = compute(${i}, "text");`);
  await createPaste(page, { text: lines.join('\n'), format: 'Code' });
  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.locator('.code__chunk')).toHaveCount(3);
  await expect(page.locator('.code__line')).toHaveCount(1234);
  await expect(page.locator('.code__line').last()).toHaveAttribute('data-line', '1234');
  await expect(page.locator('.code__line').nth(500)).toHaveAttribute('data-line', '501');
  await expect(page.locator('.code [class^=hljs]').first()).toBeVisible();
});

test('code pastes with too many lines fall back to plain text', async ({ page }) => {
  await page.goto('/');
  await page.locator('#paste-text').evaluate((el: HTMLTextAreaElement) => {
    el.value = Array.from({ length: 20_001 }, (_, i) => `line ${i}`).join('\n');
  });
  await page.getByRole('radio', { name: 'Code' }).click();
  await page.getByRole('button', { name: /Encrypt & create link/ }).click();
  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.locator('.content__plain')).toContainText('line 20000');
  await expect(page.locator('.code__line')).toHaveCount(0);
});

test('comments costlier to decrypt than the paste are skipped', async ({ page, browser }) => {
  const url = await createPaste(page, { text: 'guarded', discussion: true });
  const reader = await (await browser.newContext()).newPage();
  await reader.route(/\?[0-9a-f]{16}$/, async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.comments = Array.from({ length: 50 }, (_, i) => ({
      id: `${i}`.padStart(16, 'a'),
      pasteid: body.id,
      parentid: body.id,
      v: 2,
      adata: ['Vp3ZsxwpybbSyzRcEP8kHw==', 'w2NsFhOrA0s=', 1_000_000, 256, 128, 'aes', 'gcm', 'zlib'],
      ct: 'q4n9WsqW0dk+6r7Y1A8h2Q==',
      meta: { created: 1_700_000_000 },
    }));
    await route.fulfill({ response, json: body });
  });
  const started = Date.now();
  await reader.goto(url);
  await expect(reader.getByText('0 comments')).toBeVisible();
  expect(Date.now() - started).toBeLessThan(5_000);
});

test('posting a comment does not download the paste again', async ({ page }) => {
  await createPaste(page, { text: 'one request', discussion: true });
  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.getByText('0 comments')).toBeVisible();
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.resourceType() === 'fetch') requests.push(r.method());
  });
  await page.fill('#nick', 'an');
  await page.fill('#comment', 'local insert');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment', { hasText: 'local insert' })).toContainText('an');
  await expect(page.getByText('1 comment ·')).toBeVisible();
  expect(requests).toEqual(['POST']);
});

test('clicking an option card label flips its switch', async ({ page }) => {
  await page.goto('/');
  const burn = page.getByRole('switch', { name: 'Burn after reading' });
  await expect(burn).toHaveAttribute('aria-checked', 'false');
  await page.getByText('Deleted the first time it is opened.').click();
  await expect(burn).toHaveAttribute('aria-checked', 'true');
  await page.getByText('Not available with burn after reading.').click();
  await expect(page.getByRole('switch', { name: 'Open discussion' })).toHaveAttribute('aria-checked', 'false');
  await page.getByText('Burn after reading', { exact: true }).click();
  await expect(burn).toHaveAttribute('aria-checked', 'false');
});

test('long code lines can be wrapped, and Copy confirms on the button', async ({ page }) => {
  await createPaste(page, { text: `const long = "${'x'.repeat(400)}";\nconst b = 2;`, format: 'Code' });
  await page.getByRole('button', { name: 'Open paste' }).click();
  const scroll = page.locator('.content__scroll');
  const overflowing = () => scroll.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await overflowing()).toBe(true);
  await page.getByRole('button', { name: 'Wrap lines' }).click();
  await expect(page.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'true');
  expect(await overflowing()).toBe(false);
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
});

test('an empty discussion invites the first comment', async ({ page }) => {
  await createPaste(page, { text: 'quiet', discussion: true });
  await page.getByRole('button', { name: 'Open paste' }).click();
  await expect(page.getByText('No comments yet. Start the discussion below.')).toBeVisible();
});

test('a QR code that cannot load is reported', async ({ page }) => {
  await createPaste(page, { text: 'offline qr' });
  await page.route(/\/assets\/chunks\/qrcode-/, (route) => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("offline");' }));
  await page.getByRole('button', { name: 'Show QR code' }).click();
  await expect(page.locator('.toast')).toContainText('Could not load the QR code.');
  await expect(page.getByRole('button', { name: 'Show QR code' })).toBeVisible();
});

test('a large attachment shows how much of the limit it uses', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.size-note')).toBeHidden();
  await page.setInputFiles('input[type=file]', { name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(6 * 1024 * 1024) });
  await expect(page.locator('.size-note')).toContainText('of 10 MiB before compression');
});

test('attachment object URLs are released when the paste is left', async ({ page, problems }) => {
  const url = await createPaste(page, { text: 'with image', file: tinyPng });
  await page.goto('about:blank');
  await page.goto(url);
  const src = (await page.locator('.attachment__preview img').getAttribute('src'))!;
  const loads = () =>
    page.evaluate(
      (u) =>
        new Promise<boolean>((resolve) => {
          const img = new Image();
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = u;
        }),
      src,
    );
  expect(await loads()).toBe(true);
  await page.getByRole('link', { name: 'New paste' }).click();
  await expect(page.getByRole('heading', { name: 'New paste' })).toBeVisible();
  expect(await loads()).toBe(false);
  const revoked = problems.findIndex((p) => p.includes('ERR_FILE_NOT_FOUND'));
  expect(revoked).toBeGreaterThan(-1);
  problems.splice(revoked, 1);
});

test('the main fonts are preloaded', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  const hrefs = [...html.matchAll(/<link rel="preload" href="([^"]+\.woff2)" as="font" type="font\/woff2" crossorigin>/g)].map((m) => m[1]);
  expect(hrefs).toHaveLength(2);
  for (const href of hrefs) expect((await request.get(href)).status()).toBe(200);
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px "Inter Variable"'))).toBe(true);
});
