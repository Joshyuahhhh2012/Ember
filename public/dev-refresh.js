(() => {
  let version;
  let wasDisconnected = false;
  let timer;

  function isSafeToRefresh() {
    const browserHome = document.querySelector("#browser-home");
    const dialogs = document.querySelectorAll("dialog");
    return (!browserHome || !browserHome.hidden)
      && [...dialogs].every((dialog) => !dialog.open);
  }

  async function checkForUpdates() {
    const response = await fetch("/__dev/version", { cache: "no-store" });
    let nextVersion;
    if (response.ok) {
      nextVersion = await response.text();
    } else if (response.status === 404) {
      const pages = await Promise.all(["/", "/games.html"].map(async (path) => {
        const page = await fetch(path, { method: "HEAD", cache: "no-store" });
        if (!page.ok) throw new Error(`Could not check ${path} for updates (${page.status}).`);
        return page.headers.get("etag") || page.headers.get("last-modified") || "unknown";
      }));
      nextVersion = pages.join(":");
    } else {
      throw new Error(`Dev refresh check failed (${response.status}).`);
    }

    if (version === undefined) {
      version = nextVersion;
      return;
    }

    if (version !== nextVersion && document.visibilityState === "visible" && isSafeToRefresh()) {
      location.reload();
      return;
    }

    if (isSafeToRefresh()) version = nextVersion;
  }

  function poll() {
    checkForUpdates().then(() => {
      if (wasDisconnected) {
        console.info("Ember dev server connection restored.");
        wasDisconnected = false;
      }
    }).catch((error) => {
      if (!wasDisconnected) console.warn("Ember dev refresh is waiting for the server.", error);
      wasDisconnected = true;
    });
  }

  timer = setInterval(poll, 1200);
  poll();
})();
