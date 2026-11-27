try {
        const stored = JSON.parse(localStorage.getItem("code-deck-data-v1") || "null");
        const preference = stored?.settings?.theme || "dark";
        document.documentElement.dataset.theme = preference === "system"
          ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
          : preference;
      } catch {}
