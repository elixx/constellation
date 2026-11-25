    (() => {
      const PORT = __PORT__;
      const SERVER = "http://127.0.0.1:" + PORT;
      const KEYS = ["constellation.events.v1", "constellation.field_defs.v1", "constellation.indoor.v1", "constellation.chart.ui.v1", "constellation.review.ui.v1"];
      const MERGE = new Set(["constellation.events.v1", "constellation.field_defs.v1"]);
      const page = location.pathname.split("/").pop() || "constellation-review.html";
      const btn = document.getElementById("btnRefresh");
      const msg = document.getElementById("rfMsg");
      const built = document.getElementById("rfBuilt");
      const served = location.protocol === "http:";
      const h = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

      function show(html, { err = false, sticky = false } = {}) {
        msg.innerHTML = '<button type="button" class="rf-x" aria-label="Close">&times;</button>' + html;
        msg.classList.toggle("err", err);
        msg.hidden = false;
        msg.querySelector(".rf-x").onclick = () => { msg.hidden = true; };
        clearTimeout(show.t);
        if (!sticky) show.t = setTimeout(() => { msg.hidden = true; }, 6000);
      }

      let stamp = null;
      try { stamp = (DATA && DATA.generated_at) || (DERIVED && DERIVED.generated_at); } catch {}
      if (stamp) {
        built.textContent = "built " + stamp.slice(5, 10) + " " + stamp.slice(11, 16);
        built.title = "Data exported " + stamp.replace("T", " ") + " (local time)";
      }
      const fresh = sessionStorage.getItem("constellation.refreshed");
      if (fresh) {
        sessionStorage.removeItem("constellation.refreshed");
        built.classList.add("fresh");
        document.getElementById("rf").dataset.refreshed = fresh;
        show("Data refreshed.");
      }

      // One-time hand-over of logged events from a file:// copy (see the file-mode hint below).
      if (served && location.hash.startsWith("#import=")) {
        let n = 0;
        try {
          const incoming = JSON.parse(decodeURIComponent(location.hash.slice(8)));
          for (const k of KEYS) {
            if (typeof incoming[k] !== "string") continue;
            const cur = localStorage.getItem(k);
            if (MERGE.has(k) && cur) {
              const have = JSON.parse(cur), add = JSON.parse(incoming[k]);
              const keyOf = x => x.id || x.key || JSON.stringify(x);
              const seen = new Set(have.map(keyOf));
              const added = add.filter(x => !seen.has(keyOf(x)));
              n += added.length;
              localStorage.setItem(k, JSON.stringify(have.concat(added)));
            } else if (!cur) {
              const v = JSON.parse(incoming[k]);
              n += Array.isArray(v) ? v.length : 1;
              localStorage.setItem(k, incoming[k]);
            }
          }
          history.replaceState(null, "", location.pathname);
          sessionStorage.setItem("constellation.imported", String(n));
          location.reload();
          return;
        } catch (e) {
          history.replaceState(null, "", location.pathname);
          show("Couldn't import events from the file copy: " + h(e.message), { err: true, sticky: true });
        }
      }
      const imported = sessionStorage.getItem("constellation.imported");
      if (imported !== null) {
        sessionStorage.removeItem("constellation.imported");
        show("Imported " + h(imported) + " logged item(s) from the file:// copy.");
      }

      function fileHint() {
        const carry = {};
        for (const k of KEYS) { const v = localStorage.getItem(k); if (v) carry[k] = v; }
        const href = SERVER + "/" + page + (Object.keys(carry).length ? "#import=" + encodeURIComponent(JSON.stringify(carry)) : "");
        show("Refresh runs through the local server. Double-click <code>launch.cmd</code> in this folder (or run " +
             "<code>python3 serve.py --open</code>), then use the page it opens." +
             (Object.keys(carry).length
               ? '<br><br>Events you logged on this file copy stay in this file copy. <a href="' + h(href) + '">Open the served page with them</a> once the server is running.'
               : ""), { sticky: true });
      }

      let polling = false, wanted = null;
      async function poll() {
        if (polling) return;
        polling = true;
        btn.disabled = true;
        for (;;) {
          let st;
          try { st = await (await fetch("/api/status", { cache: "no-store" })).json(); }
          catch { show("The local server stopped responding. Start <code>launch.cmd</code> again.", { err: true, sticky: true }); break; }
          if (st.state === "running") {
            btn.textContent = st.total ? "Refreshing " + st.index + "/" + st.total : "Refreshing";
            btn.title = st.step || "";
          } else if (wanted === null || st.run >= wanted) {
            if (st.state === "ok") {
              sessionStorage.setItem("constellation.refreshed", st.finished_at || "1");
              location.reload();
              return;
            }
            if (st.state === "error") {
              show("Refresh failed at <code>" + h(st.error || "?") + "</code>. The page still shows the previous build." +
                   "<pre>" + h((st.log || []).slice(-12).join("\n")) + "</pre>", { err: true, sticky: true });
            }
            break;
          }
          await new Promise(r => setTimeout(r, 1000));
        }
        polling = false;
        btn.disabled = false;
        btn.textContent = "Refresh";
        btn.title = "Re-export from Garmin, Agent and Open-Meteo and rebuild both pages";
      }

      btn.addEventListener("click", async () => {
        if (!served) return fileHint();
        btn.disabled = true;
        btn.textContent = "Refreshing";
        try {
          const r = await fetch("/api/refresh", { method: "POST", headers: { "X-Constellation": "refresh" } });
          const j = await r.json();
          wanted = j.run;
        } catch {
          btn.disabled = false;
          btn.textContent = "Refresh";
          return show("Can't reach the local server. Start <code>launch.cmd</code> again.", { err: true, sticky: true });
        }
        poll();
      });

      if (served) {
        fetch("/api/status", { cache: "no-store" }).then(r => r.json()).then(st => { if (st.state === "running") poll(); }).catch(() => {});
      }
    })();
