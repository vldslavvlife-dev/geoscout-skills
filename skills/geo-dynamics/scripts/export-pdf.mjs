#!/usr/bin/env node
/* global console, process, document */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

async function main() {
  const [, , input, output] = process.argv;
  if (!input || !output || path.extname(output).toLowerCase() !== '.pdf') {
    throw new Error('Usage: node export-pdf.mjs <report.html> <report.pdf>');
  }
  const inputPath = path.resolve(input);
  const outputPath = path.resolve(output);
  if (inputPath === outputPath) throw new Error('Input and output must differ.');
  fs.accessSync(inputPath, fs.constants.R_OK);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.goto(pathToFileURL(inputPath).href, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 30000 });
    const diagnostics = await page.evaluate(() => {
      const brokenImages = Array.from(document.images)
        .filter(img => !img.complete || img.naturalWidth === 0).map(img => img.getAttribute('src'));
      const pages = Array.from(document.querySelectorAll('.page'));
      const overflow = pages.flatMap((page, index) => {
        const box = page.getBoundingClientRect();
        const clipped = page.scrollHeight - page.clientHeight > 1 || page.scrollWidth - page.clientWidth > 1;
        const childrenOutside = Array.from(page.querySelectorAll('*')).some(child => {
          const rect = child.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 &&
            (rect.bottom > box.bottom + 1 || rect.right > box.right + 1 || rect.left < box.left - 1);
        });
        return clipped || childrenOutside ? [index + 1] : [];
      });
      return { pages: pages.length, overflow, brokenImages,
        preferredFontLoaded: document.fonts.check('12px "Golos Text"') &&
          Array.from(document.fonts).some(font => font.family.includes('Golos Text') && font.status === 'loaded') };
    });
    if (!diagnostics.pages) throw new Error('No .page report sections found.');
    if (diagnostics.brokenImages.length) throw new Error('Report contains images that failed to load. Remove or fix the logo URL.');
    if (diagnostics.overflow.length) throw new Error(`Content overflows page(s): ${diagnostics.overflow.join(', ')}. Fix layout before exporting.`);
    if (!diagnostics.preferredFontLoaded) console.warn('Golos Text unavailable; system fallback used. Visually verify the PDF.');
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const bytes = await page.pdf({ format: 'A4', preferCSSPageSize: true,
      printBackground: true, displayHeaderFooter: false });
    fs.writeFileSync(outputPath, bytes, { flag: 'wx' });
    console.log(`OK: ${outputPath} (${diagnostics.pages} pages)`);
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
