const app = require("../server/src/index.js");

// Vercel routes every /api/* request here through the rewrite in vercel.json.
// The rewrite passes the original path in the __path query parameter, which we
// restore before handing the request to Express.
module.exports = (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const original = url.searchParams.get("__path");
    if (original !== null) {
      url.searchParams.delete("__path");
      const query = url.searchParams.toString();
      const path = original.replace(/^\/+/, "");
      req.url = "/api/" + path + (query ? "?" + query : "");
    }
  } catch (error) {
    console.error("Could not restore the API path", error);
  }
  return app(req, res);
};
