    // Line looks: which colour, dash and width each plotted line gets. Pure functions, no page or
    // chart library needed (test_chart_style.cjs loads this file on its own).
    //
    // A line keeps its metric's default colour unless an earlier line already has that colour or one
    // close to it: many defaults are identical or near-identical, and two such lines cannot be told
    // apart. The later line then takes the first palette colour that is free. A dash is only used to set
    // lines apart once no colour is left. A look the user set is never changed.

    // Auto-assign order: well separated from each other and from the amber/yellow the page already uses.
    const SERIES_PALETTE = ["#4da1d8", "#c07dba", "#60ac72", "#f19299", "#5ee2e2", "#e6e0d2",
      "#a9a6f7", "#a8bc65", "#e7b4fe", "#d6563f", "#c9e27a", "#aacdfb"];
    // Offered in the editor after the palette: the page's own amber and yellow.
    const PICKER_EXTRA = ["#d08a3a", "#e8c07a"];
    // Lightweight Charts LineStyle ids, in the order the editor offers them. `dash` draws the sample.
    const LINE_STYLES = [
      { id: 0, label: "Solid", dash: "" },
      { id: 2, label: "Dashed", dash: "4 3" },
      { id: 3, label: "Long dashes", dash: "7 3" },
      { id: 1, label: "Dotted", dash: "1.5 2.5" },
      { id: 4, label: "Sparse dots", dash: "1.5 5" }
    ];
    const LINE_WIDTHS = [1, 2, 3, 4];
    // OKLab distances, judged on 1 px lines over the page background. Closer than COLOR_NEAR: the two
    // lines read as one colour (slate and periwinkle, orange and red). COLOR_CLEAR and up: told apart at a glance.
    const COLOR_NEAR = 0.115;
    const COLOR_CLEAR = 0.15;
    // Dashes tried, in order, when colour alone cannot set a line apart.
    const AUTO_DASHES = [0, 2, 1];
    const HEX = /^#[0-9a-f]{6}$/i;

    const _lab = {};
    function oklab(hex) {
      if (_lab[hex]) return _lab[hex];
      const n = parseInt(hex.slice(1), 16);
      const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const r = lin(n >> 16 & 255), g = lin(n >> 8 & 255), b = lin(n & 255);
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      return (_lab[hex] = [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s]);
    }
    function colorDistance(a, b) {
      const x = oklab(a), y = oklab(b);
      return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
    }

    // One saved look: only valid fields survive, so a damaged or hand-edited entry cannot break the chart.
    function cleanStyle(o) {
      const out = {};
      if (!o || typeof o !== "object") return out;
      if (typeof o.color === "string" && HEX.test(o.color)) out.color = o.color.toLowerCase();
      if (LINE_STYLES.some(s => s.id === o.style)) out.style = o.style;
      if (LINE_WIDTHS.includes(o.width)) out.width = o.width;
      return out;
    }
    function cleanStyles(raw) {
      const out = {};
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
      Object.keys(raw).forEach(id => {
        const s = cleanStyle(raw[id]);
        if (Object.keys(s).length) out[id] = s;
      });
      return out;
    }

    // ids: the selected metrics in the order they were selected. colorOf(id): the metric's default colour.
    // overrides: { id: { color?, style?, width? } } as set by the user. Returns { id: { color, style,
    // width, auto } }; `auto` marks a colour that was moved off the metric's default.
    function resolveStyles(ids, colorOf, overrides, sourceId) {
      const out = {}, taken = [];
      const fixed = id => !!(overrides[id] && overrides[id].color);
      // Distance from colour c to the nearest line already placed: any line, or only those drawn with
      // `dash`. Infinity when there is none.
      const gap = (c, dash) => Math.min(...taken.filter(t => dash == null || t.style === dash).map(t => colorDistance(t.color, c)));
      // Lines with a colour the user chose are placed first, so a default never displaces a choice.
      ids.filter(fixed).concat(ids.filter(id => !fixed(id))).forEach(id => {
        const o = overrides[id] || {}, base = colorOf(id);
        // Colour first, judged against every placed line whatever its dash: changing a line's dash never
        // changes its colour. The default if it is free; else the first palette colour that is clearly
        // apart, else the first that is apart at all. First fit in a fixed order, so a line's colour only
        // moves when a line that blocked it comes or goes.
        let color = o.color || (gap(base) >= COLOR_NEAR ? base
          : SERIES_PALETTE.find(c => gap(c) >= COLOR_CLEAR) || SERIES_PALETTE.find(c => gap(c) >= COLOR_NEAR));
        let style = o.style != null ? o.style : 0;
        if (!color || gap(color) < COLOR_NEAR) {
          // No colour is free, or the colour the user chose is in use: a dash sets the line apart instead.
          const colors = color ? [color] : [base].concat(SERIES_PALETTE);
          const dashes = o.style != null ? [o.style] : AUTO_DASHES;
          let pick = null;
          for (let i = 0; i < dashes.length && !pick; i++) {
            const c = colors.find(x => gap(x, dashes[i]) >= COLOR_NEAR);
            if (c) pick = { color: c, style: dashes[i] };
          }
          color = pick ? pick.color : color || base;
          style = pick ? pick.style : style;
        }
        taken.push({ color, style });
        out[id] = { color, style, width: o.width || (id === sourceId ? 2 : 1), auto: !o.color && color !== base };
      });
      return out;
    }

    function fadeColor(hex, alpha) {
      const n = parseInt(hex.slice(1), 16);
      return `rgba(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255}, ${alpha})`;
    }
    // Small line sample for the legend, the rail, the editor and the hover tooltip.
    function swatchSVG(look) {
      const ls = LINE_STYLES.find(s => s.id === look.style) || LINE_STYLES[0];
      return `<svg class="ln" width="18" height="10" viewBox="0 0 18 10" aria-hidden="true"><line x1="1" y1="5" x2="17" y2="5" stroke="${look.color}" stroke-width="${(look.width || 1) + 0.5}"${ls.dash ? ` stroke-dasharray="${ls.dash}"` : ""} /></svg>`;
    }
    if (typeof module !== "undefined" && module.exports) {
      module.exports = { SERIES_PALETTE, PICKER_EXTRA, LINE_STYLES, LINE_WIDTHS, COLOR_NEAR, COLOR_CLEAR, colorDistance,
        cleanStyle, cleanStyles, resolveStyles, fadeColor, swatchSVG };
    }
