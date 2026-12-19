const images = new WeakMap<HTMLElement, Paint>();
const staging = new WeakMap<HTMLCanvasElement, HTMLDivElement>();
const serializer = new XMLSerializer();
const MAX_PIXELS = 4096 * 2160;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 1000;
const XLINK = "http://www.w3.org/1999/xlink";

interface Paint {
  source?: string;
  width?: number;
  height?: number;
  image?: HTMLImageElement;
  pending?: Promise<void>;
  error?: unknown;
  retryAt?: number;
}

export function mountHtmlPaint(canvas: HTMLCanvasElement, root: HTMLElement): void {
  let layout = staging.get(canvas);
  if (!layout) {
    const container = document.createElement("div");
    container.inert = true;
    container.setAttribute("aria-hidden", "true");
    container.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;";
    document.body.append(container);
    staging.set(canvas, container);
    layout = container;
    const observer = new MutationObserver(() => {
      if (canvas.isConnected) return;
      observer.disconnect();
      container.remove();
      staging.delete(canvas);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  layout.append(root);
}

function mediaSnapshot(element: HTMLCanvasElement | HTMLVideoElement): string {
  if (element instanceof HTMLCanvasElement) return element.toDataURL();
  if (element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    throw new Error("HTML paint video has no decoded frame.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = element.videoWidth;
  canvas.height = element.videoHeight;
  if (canvas.width * canvas.height > MAX_PIXELS) {
    throw new Error("HTML paint video exceeds the supported image size.");
  }
  canvas.getContext("2d")!.drawImage(element, 0, 0);
  return canvas.toDataURL();
}

function snapshot(root: HTMLElement, loadedImages: Map<string, HTMLImageElement>): string {
  const clone = root.cloneNode(true) as HTMLElement;
  const original = [root, ...root.querySelectorAll<HTMLElement>("*")];
  const copies = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  const pseudoRules: string[] = [];
  for (const [index, element] of original.entries()) {
    let target = copies[index]!;
    if (["SCRIPT", "STYLE", "LINK", "IFRAME", "OBJECT", "EMBED", "SOURCE"].includes(element.tagName)) {
      target.remove();
      continue;
    }
    if (element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement) {
      const image = document.createElement("img");
      image.src = mediaSnapshot(element);
      target.replaceWith(image);
      target = image;
    }
    for (const attribute of Array.from(target.attributes)) {
      if (/^on/i.test(attribute.name)) target.removeAttribute(attribute.name);
    }
    const style = getComputedStyle(element);
    target.removeAttribute("style");
    copyStyle(style, target.style);
    target.removeAttribute("data-orbital-pseudo");
    for (const pseudo of ["::before", "::after"]) {
      const computed = getComputedStyle(element, pseudo);
      if (["", "normal", "none"].includes(computed.content) || computed.display === "none") continue;
      target.setAttribute("data-orbital-pseudo", String(index));
      const declaration = document.createElement("span").style;
      copyStyle(computed, declaration);
      pseudoRules.push(`[data-orbital-pseudo="${index}"]${pseudo}{${declaration.cssText}}`);
    }
    if (element instanceof HTMLImageElement) {
      target.removeAttribute("srcset");
      if (element.currentSrc) {
        target.setAttribute("src", element.currentSrc);
        if (element.complete && element.naturalWidth) loadedImages.set(element.currentSrc, element);
      }
    }
  }
  if (pseudoRules.length) {
    const rules = document.createElement("style");
    rules.textContent = pseudoRules.join("\n");
    clone.append(rules);
  }
  return serializer.serializeToString(clone);
}

function copyStyle(source: CSSStyleDeclaration, target: CSSStyleDeclaration): void {
  for (const property of Array.from(source)) {
    target.setProperty(property, source.getPropertyValue(property));
  }
  target.setProperty("animation", "none", "important");
  target.setProperty("transition", "none", "important");
}

async function fetchImage(url: URL): Promise<string> {
  const response = await fetch(url, {
    credentials: "same-origin",
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("Could not load an HTML paint image.");
  const blob = await response.blob();
  if (!blob.type.startsWith("image/") || blob.size > MAX_IMAGE_BYTES) {
    throw new Error("Invalid HTML paint image.");
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return data + url.hash;
}

function imagePixels(image: HTMLImageElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  if (!canvas.width || !canvas.height || canvas.width * canvas.height > MAX_PIXELS) {
    throw new Error("HTML paint image exceeds the supported image size.");
  }
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return canvas.toDataURL();
}

async function readImagePixels(url: URL, crossOrigin: boolean): Promise<string> {
  const image = new Image();
  if (crossOrigin) image.crossOrigin = "anonymous";
  const timeout = setTimeout(() => image.removeAttribute("src"), IMAGE_TIMEOUT_MS);
  try {
    image.src = url.href;
    await image.decode();
    return imagePixels(image);
  } finally {
    clearTimeout(timeout);
  }
}

async function inlineImage(source: string, loaded?: HTMLImageElement): Promise<string> {
  const url = new URL(source, document.baseURI);
  if (!["http:", "https:", "blob:", "tauri:", "asset:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Unsupported HTML paint image URL.");
  }
  const remote = (url.protocol === "http:" || url.protocol === "https:") &&
    (url.protocol !== location.protocol || url.host !== location.host);
  try {
    return await fetchImage(url);
  } catch {
    // WebKit may decode an image even when fetch is unavailable for its
    // scheme, MIME type or content policy. Canvas still enforces origin rules.
    if (loaded?.currentSrc === url.href && loaded.complete && loaded.naturalWidth) {
      try {
        return imagePixels(loaded);
      } catch (error) {
        // A display-only image may still have an anonymous CORS variant.
        if (!(error instanceof DOMException) || error.name !== "SecurityError") throw error;
      }
    }
    try {
      return await readImagePixels(url, remote);
    } catch (error) {
      if (remote || (error instanceof DOMException && error.name === "SecurityError")) {
        throw new Error("Could not read a cross-origin HTML paint image. Check that the image is reachable and allows CORS, or import it as a project asset.");
      }
      if (error instanceof Error && error.message.startsWith("HTML paint image")) throw error;
      throw new Error("Could not load an HTML paint image. Check that the image is reachable and supported by WebKit.");
    }
  }
}

async function inlineImages(source: string, loaded: Map<string, HTMLImageElement>): Promise<string> {
  const urls = new Set<string>();
  const xml = new DOMParser().parseFromString(source, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("Invalid HTML paint snapshot.");
  const imageAttrs: Array<[Element, string, string]> = [];
  for (const image of xml.querySelectorAll("img[src], image")) {
    const attr = image.localName === "img" ? "src" : "href";
    const url = (image.getAttribute(attr) ?? image.getAttributeNS(XLINK, "href"))?.trim();
    if (url && !/^(data:|#)/i.test(url)) {
      urls.add(url);
      imageAttrs.push([image, attr, url]);
    }
  }
  const cssUrls = /url\((?:"([^"]+)"|'([^']+)'|([^)]*))\)/g;
  const inlineStyles = [...xml.querySelectorAll("[style]")];
  const sheets = [...xml.querySelectorAll("style")];
  const styles = [...inlineStyles.map((el) => el.getAttribute("style")!), ...sheets.map((el) => el.textContent ?? "")];
  for (const style of styles) {
    for (const match of style.matchAll(cssUrls)) {
      const url = (match[1] ?? match[2] ?? match[3]!).trim();
      if (url && !/^(data:|#)/i.test(url)) urls.add(url);
    }
  }
  const resources = new Map(await Promise.all([...urls].map(async (url) =>
    [url, await inlineImage(url, loaded.get(url))] as const,
  )));
  for (const [image, attr, url] of imageAttrs) {
    image.setAttribute(attr, resources.get(url)!);
    image.removeAttributeNS(XLINK, "href");
  }
  const replaceUrls = (style: string) => style.replace(cssUrls, (match, quoted, single, bare) => {
    const data = resources.get((quoted ?? single ?? bare).trim());
    return data ? `url("${data}")` : match;
  });
  for (const el of inlineStyles) el.setAttribute("style", replaceUrls(el.getAttribute("style")!));
  for (const el of sheets) el.textContent = replaceUrls(el.textContent ?? "");
  return serializer.serializeToString(xml.documentElement);
}

async function decodeHtml(html: string, width: number, height: number): Promise<HTMLImageElement> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${html}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  return image;
}

let support: Promise<void> | undefined;

async function verifyPixelReadback(): Promise<void> {
  const image = await decodeHtml('<div xmlns="http://www.w3.org/1999/xhtml" style="width:8px;height:8px;background:#f00"></div>', 8, 8);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  const [red, green, blue, alpha] = ctx.getImageData(4, 4, 1, 1).data;
  if (red !== 255 || green || blue || alpha !== 255) {
    throw new Error("This WebKit version did not render the HTML paint test pixel.");
  }
}

async function rasterize(source: string, loaded: Map<string, HTMLImageElement>, width: number, height: number): Promise<HTMLImageElement> {
  await (support ??= verifyPixelReadback().catch((error: unknown) => {
    support = undefined;
    throw error;
  }));
  const image = await decodeHtml(await inlineImages(source, loaded), width, height);
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const context = probe.getContext("2d")!;
  context.drawImage(image, 0, 0, 1, 1);
  context.getImageData(0, 0, 1, 1);
  return image;
}

function update(root: HTMLElement, width: number, height: number, retry = false): Paint {
  let paint = images.get(root);
  if (!paint) {
    paint = {};
    images.set(root, paint);
  }
  if (paint.pending || width <= 0 || height <= 0) return paint;
  if (!Number.isFinite(width * height) || Math.ceil(width) * Math.ceil(height) > MAX_PIXELS) {
    paint.source = undefined;
    paint.image = undefined;
    paint.error = new Error("HTML paint exceeds the supported image size.");
    return paint;
  }
  let source: string;
  const loaded = new Map<string, HTMLImageElement>();
  try {
    source = snapshot(root, loaded);
  } catch (error) {
    paint.source = undefined;
    paint.image = undefined;
    paint.error = error;
    return paint;
  }
  if (source === paint.source && width === paint.width && height === paint.height &&
      (paint.image || (!retry && performance.now() < (paint.retryAt ?? 0)))) return paint;
  paint.source = source;
  paint.width = width;
  paint.height = height;
  const state = paint;
  state.pending = rasterize(source, loaded, width, height).then((image) => {
    state.image = image;
    state.error = undefined;
  }, (error: unknown) => {
    state.image = undefined;
    state.error = error;
    state.retryAt = performance.now() + RETRY_DELAY_MS;
  }).finally(() => { state.pending = undefined; });
  return state;
}

export async function prepareHtmlPaint(
  root: HTMLElement, width: number, height: number, ready: () => Promise<void>,
): Promise<void> {
  root.style.width = `${width}px`;
  root.style.height = `${height}px`;
  await ready();
  await images.get(root)?.pending;
  const paint = update(root, width, height, true);
  await paint.pending;
  if (paint.error) {
    const detail = paint.error instanceof Error ? paint.error.message : "The snapshot could not be rendered.";
    throw new Error(`HTML paint could not be exported. ${detail}`, { cause: paint.error });
  }
}

export function drawHtmlPaint(
  ctx: CanvasRenderingContext2D, root: HTMLElement, width: number, height: number, realtime: boolean,
): void {
  const paint = realtime ? update(root, width, height) : images.get(root);
  if (paint?.image) {
    ctx.drawImage(paint.image, 0, 0, width, height);
  } else if (paint?.error) {
    ctx.fillStyle = "#921b29";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#fff";
    ctx.font = "14px sans-serif";
    const message = paint.error instanceof Error && paint.error.message.startsWith("Could not read a cross-origin")
      ? "Image unavailable. Allow CORS or import the image."
      : "HTML paint unavailable";
    ctx.fillText(message, 8, 20, Math.max(1, width - 16));
  }
}
