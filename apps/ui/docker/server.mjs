import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const serviceName = "hey-hey-ui";
const distDir = process.env.DIST_DIR || path.join(process.cwd(), "dist");
const host = process.env.HOST || "0.0.0.0";
const port = Number.parseInt(process.env.PORT || "5173", 10);
const logLevel = process.env.LOG_LEVEL || "info";
// Opt-in: the desktop app keeps runtime configuration in its writable profile
// so the signed, read-only bundle is never modified. Unset, it lives in dist.
const runtimeConfigPath =
  process.env.RUNTIME_CONFIG_PATH || path.join(distDir, "runtime-config.js");

const logLevels = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const levelValue = logLevels[logLevel] ?? logLevels.info;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// Opt-in same-origin proxy: the local installation sets API_PROXY_TARGET so
// the browser reaches pages, API calls and live updates through one address.
// Hosted deployments never set it and serve exactly as before.
const apiProxyTarget = process.env.API_PROXY_TARGET
  ? new URL(process.env.API_PROXY_TARGET)
  : null;
const apiProxyPrefixes = ["/api/", "/socket.io/"];

function isProxiedPath(requestPath) {
  return (
    apiProxyTarget !== null &&
    apiProxyPrefixes.some((prefix) => requestPath.startsWith(prefix))
  );
}

function proxyHttpRequest(req, res) {
  const upstream = httpRequest(
    {
      hostname: apiProxyTarget.hostname,
      port: apiProxyTarget.port,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    (upstreamResponse) => {
      res.writeHead(
        upstreamResponse.statusCode || 502,
        upstreamResponse.headers,
      );
      upstreamResponse.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    log("error", "api_proxy_error", { message: error.message });
    if (!res.headersSent) {
      res.statusCode = 502;
    }
    res.end();
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const upstream = netConnect(
    Number(apiProxyTarget.port),
    apiProxyTarget.hostname,
    () => {
      const headerLines = Object.entries(req.headers).map(
        ([name, value]) => `${name}: ${value}`,
      );
      upstream.write(
        `${req.method} ${req.url} HTTP/1.1\r\n${headerLines.join("\r\n")}\r\n\r\n`,
      );
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    },
  );
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

function log(level, event, data = {}) {
  const nextLevel = logLevels[level] ?? logLevels.info;
  if (nextLevel < levelValue) {
    return;
  }

  process.stdout.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      event,
      service: serviceName,
      ...data,
    })}\n`,
  );
}

function readRuntimeValue(name, defaultValue = "") {
  const valueFromEnv = process.env[name];
  const fileVar = `${name}_FILE`;
  const valueFilePath = process.env[fileVar];

  if (valueFromEnv && valueFilePath) {
    log("warn", "runtime_value_conflict", {
      variable: name,
      fileVariable: fileVar,
      resolution: "environment_variable_precedence",
    });
    return valueFromEnv;
  }

  if (valueFilePath) {
    try {
      return readFileSync(valueFilePath, "utf8").trim();
    } catch (error) {
      log("error", "runtime_file_read_failed", {
        variable: name,
        fileVariable: fileVar,
        filePath: valueFilePath,
        message: error instanceof Error ? error.message : "Unknown error",
      });
      process.exit(1);
    }
  }

  if (valueFromEnv !== undefined) {
    return valueFromEnv;
  }

  return defaultValue;
}

function normalizeBasePath(value) {
  if (!value) {
    return "/api/v1";
  }
  return value.startsWith("/") ? value : `/${value}`;
}

function stripApiVersionSuffix(basePath) {
  return (basePath || "").replace(/\/api(?:\/v\d+)?\/?$/, "");
}

function buildHttpUrl(protocol, apiHost, apiPort, basePath) {
  const protocolValue = protocol || "http";
  const hostValue = apiHost || "localhost";
  const portSegment = apiPort ? `:${apiPort}` : "";
  const normalizedBasePath = basePath
    ? basePath.startsWith("/")
      ? basePath
      : `/${basePath}`
    : "";
  return `${protocolValue}://${hostValue}${portSegment}${normalizedBasePath}`;
}

function buildWsUrl(protocol, apiHost, apiPort, basePath) {
  const normalizedProtocol = protocol === "https" ? "wss" : "ws";
  const websocketBasePath = stripApiVersionSuffix(basePath);
  return buildHttpUrl(normalizedProtocol, apiHost, apiPort, websocketBasePath);
}

async function writeRuntimeConfig() {
  const apiProtocol = readRuntimeValue("API_PROTOCOL", "http");
  const apiHost = readRuntimeValue("API_HOST", "localhost");
  const apiPort = readRuntimeValue("API_PORT", "3000");
  const apiBasePath = normalizeBasePath(
    readRuntimeValue("API_BASE_PATH", "/api/v1"),
  );
  const explicitApiUrl = readRuntimeValue("VITE_API_URL", "");
  const explicitWsUrl = readRuntimeValue("VITE_WS_URL", "");
  const runtimeEnv = readRuntimeValue(
    "VITE_ENV",
    process.env.NODE_ENV || "production",
  );

  const apiUrl =
    explicitApiUrl || buildHttpUrl(apiProtocol, apiHost, apiPort, apiBasePath);
  const wsUrl =
    explicitWsUrl || buildWsUrl(apiProtocol, apiHost, apiPort, apiBasePath);

  const runtimeConfig = {
    deployment: readRuntimeValue("VITE_DEPLOYMENT", "hosted"),
    apiProtocol,
    apiHost,
    apiPort,
    apiBasePath,
    apiUrl,
    wsUrl,
    env: runtimeEnv,
    goatCounterEndpoint: readRuntimeValue("VITE_GOATCOUNTER_ENDPOINT", ""),
    localAgentPort: readRuntimeValue("VITE_LOCAL_AGENT_PORT", ""),
    botCheckSiteKey: readRuntimeValue("VITE_BOT_CHECK_SITE_KEY", ""),
    macDownloadUrl: readRuntimeValue("VITE_MAC_DOWNLOAD_URL", ""),
    windowsDownloadUrl: readRuntimeValue("VITE_WINDOWS_DOWNLOAD_URL", ""),
  };

  const runtimeConfigContent = `window.__HEY_HEY_RUNTIME_CONFIG__ = Object.freeze(${JSON.stringify(
    runtimeConfig,
    null,
    2,
  )});\n`;

  await mkdir(path.dirname(runtimeConfigPath), { recursive: true });
  await writeFile(runtimeConfigPath, runtimeConfigContent, "utf8");

  log("info", "runtime_config_ready", {
    runtimeConfigPath,
    apiUrl,
    wsUrl,
    apiProtocol,
    apiHost,
    apiPort,
    apiBasePath,
  });
}

// Static sites published beside the app on the same origin (public Help and the blog).
// Each is served only from its own build: a missing page answers with the
// site's own 404 page and status, never the app shell. A site that was not
// packaged (desktop, development) answers 404 for its whole path.
const staticSites = [
  {
    name: "help",
    pathPrefix: "/help/",
    directory: process.env.HELP_DIST_DIR || path.join(distDir, "help"),
  },
  {
    name: "blog",
    pathPrefix: "/blog/",
    directory: process.env.BLOG_DIST_DIR || path.join(distDir, "blog"),
  },
];

function findStaticSite(requestPath) {
  return staticSites.find(
    ({ pathPrefix }) =>
      requestPath === pathPrefix.slice(0, -1) ||
      requestPath.startsWith(pathPrefix),
  );
}

async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch (_error) {
    return false;
  }
}

/**
 * Resolves a request inside a static site to a file to serve, a canonical
 * trailing-slash redirect, or the site's 404 page.
 */
async function resolveStaticSiteRequest(site, requestPath) {
  if (!requestPath.startsWith(site.pathPrefix)) {
    return { kind: "redirect", location: site.pathPrefix };
  }

  const sitePath = requestPath.slice(site.pathPrefix.length - 1);
  const filePath = getFilePathFromRequestPath(sitePath, site.directory);
  if (filePath && (await isFile(filePath))) {
    return { kind: "file", filePath };
  }

  // Pages are directories; their canonical address ends in "/".
  if (
    filePath &&
    !sitePath.endsWith("/") &&
    (await isFile(path.join(filePath, "index.html")))
  ) {
    return { kind: "redirect", location: `${requestPath}/` };
  }

  const notFoundPath = path.join(site.directory, "404.html");
  return {
    kind: "not_found",
    filePath: (await isFile(notFoundPath)) ? notFoundPath : null,
  };
}

/**
 * Only content-hashed build output may be cached forever. Pages, the search
 * entry files and authored assets keep their names across releases, so the
 * browser must revalidate them to see a new build.
 */
function staticSiteCacheControl(site, filePath) {
  const relativePath = path
    .relative(site.directory, filePath)
    .split(path.sep)
    .join("/");
  const contentHashed =
    relativePath.startsWith("_astro/") ||
    relativePath.startsWith("pagefind/fragment/") ||
    relativePath.startsWith("pagefind/index/");
  return contentHashed ? "public, max-age=31536000, immutable" : "no-cache";
}

function getFilePathFromRequestPath(requestPath, rootDir = distDir) {
  const normalizedPath = path.posix.normalize(requestPath);
  if (normalizedPath.includes("..")) {
    return null;
  }

  const requestedPath =
    normalizedPath === "/"
      ? "/index.html"
      : normalizedPath.endsWith("/")
        ? `${normalizedPath}index.html`
        : normalizedPath;

  return path.join(rootDir, requestedPath);
}

async function resolvePathToServe(requestPath) {
  if (requestPath === "/runtime-config.js") {
    return runtimeConfigPath;
  }

  const directPath = getFilePathFromRequestPath(requestPath);
  if (!directPath) {
    return null;
  }

  try {
    const directStat = await stat(directPath);
    if (directStat.isFile()) {
      return directPath;
    }
  } catch (_error) {
    // Fall back to index.html for SPA routes.
  }

  if (requestPath.startsWith("/config/")) {
    return null;
  }

  const indexPath = path.join(distDir, "index.html");
  return existsSync(indexPath) ? indexPath : null;
}

function getContentType(filePath) {
  if (path.basename(filePath) === "rss.xml") {
    return "application/rss+xml; charset=utf-8";
  }

  const extension = path.extname(filePath).toLowerCase();
  return contentTypes[extension] || "application/octet-stream";
}

function getAcceptedEncodings(req) {
  const acceptEncoding = req.headers["accept-encoding"] || "";
  return new Set(
    acceptEncoding.split(",").map((s) => s.trim().toLowerCase().split(";")[0]),
  );
}

function findCompressedVariant(filePath, encodings) {
  if (encodings.has("br")) {
    const brPath = `${filePath}.br`;
    if (existsSync(brPath)) {
      return { path: brPath, encoding: "br" };
    }
  }
  if (encodings.has("gzip")) {
    const gzPath = `${filePath}.gz`;
    if (existsSync(gzPath)) {
      return { path: gzPath, encoding: "gzip" };
    }
  }
  return null;
}

function sendFile(
  req,
  res,
  { filePath, requestPath, statusCode, cacheControl },
) {
  const encodings = getAcceptedEncodings(req);
  const compressed = findCompressedVariant(filePath, encodings);
  const finalFilePath = compressed?.path ?? filePath;

  res.statusCode = statusCode;
  res.setHeader("Content-Type", getContentType(filePath));
  res.setHeader("Cache-Control", cacheControl);

  if (compressed) {
    res.setHeader("Content-Encoding", compressed.encoding);
    res.setHeader("Vary", "Accept-Encoding");
  }

  const stream = createReadStream(finalFilePath);
  stream.on("error", (error) => {
    log("error", "file_stream_error", {
      path: requestPath,
      filePath,
      message: error.message,
    });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify({ error: "Internal Server Error" }));
  });
  stream.pipe(res);
}

async function serveStaticSite(req, res, site, requestPath) {
  const resolved = await resolveStaticSiteRequest(site, requestPath);

  if (resolved.kind === "redirect") {
    const query = new URL(req.url || "/", "http://localhost").search;
    res.statusCode = 308;
    res.setHeader("Location", `${resolved.location}${query}`);
    res.end();
    return;
  }

  if (resolved.kind === "file") {
    sendFile(req, res, {
      filePath: resolved.filePath,
      requestPath,
      statusCode: 200,
      cacheControl: staticSiteCacheControl(site, resolved.filePath),
    });
    return;
  }

  if (!resolved.filePath) {
    log("warn", "static_site_unavailable", {
      site: site.name,
      directory: site.directory,
      path: requestPath,
    });
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Not Found");
    return;
  }

  sendFile(req, res, {
    filePath: resolved.filePath,
    requestPath,
    statusCode: 404,
    cacheControl: "no-cache",
  });
}

await writeRuntimeConfig();

const server = createServer(async (req, res) => {
  const startedAt = Date.now();
  const method = req.method || "GET";
  const hostHeader = req.headers.host || "localhost";
  let requestPath = "/";

  res.once("finish", () => {
    log("info", "http_request", {
      method,
      path: requestPath,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
      userAgent: req.headers["user-agent"] || "",
    });
  });

  try {
    const url = new URL(req.url || "/", `http://${hostHeader}`);
    requestPath = url.pathname;

    if (isProxiedPath(requestPath)) {
      proxyHttpRequest(req, res);
      return;
    }

    if (requestPath === "/health") {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ status: "ok", service: serviceName }));
      return;
    }

    const staticSite = findStaticSite(requestPath);
    if (staticSite) {
      await serveStaticSite(req, res, staticSite, requestPath);
      return;
    }

    const filePath = await resolvePathToServe(requestPath);
    if (!filePath) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    let cacheControl = "public, max-age=31536000, immutable";
    if (
      filePath.endsWith("index.html") ||
      filePath.endsWith("runtime-config.js") ||
      requestPath.startsWith("/config/")
    ) {
      cacheControl = "no-store";
    }

    sendFile(req, res, {
      filePath,
      requestPath,
      statusCode: 200,
      cacheControl,
    });
  } catch (error) {
    log("error", "request_handling_error", {
      path: requestPath,
      message: error instanceof Error ? error.message : "Unknown error",
    });

    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify({ error: "Internal Server Error" }));
  }
});

server.on("upgrade", (req, socket, head) => {
  const requestPath = new URL(req.url || "/", "http://localhost").pathname;
  if (!isProxiedPath(requestPath)) {
    socket.destroy();
    return;
  }
  proxyUpgrade(req, socket, head);
});

server.listen(port, host, () => {
  const address = server.address();
  log("info", "server_started", {
    host,
    port: typeof address === "object" && address ? address.port : port,
    distDir,
    logLevel,
  });
});

// The desktop app stops this worker by closing the IPC channel it opened (Windows has no POSIX
// signals). Open proxied sockets would hold the server open, so they are closed too.
process.once("disconnect", () => {
  log("info", "server_stopping", { reason: "disconnect" });
  server.close(() => process.exit(0));
  server.closeAllConnections();
  // Upgraded websocket sockets are not HTTP connections; don't let one hold the stop.
  setTimeout(() => process.exit(0), 5_000).unref();
});
