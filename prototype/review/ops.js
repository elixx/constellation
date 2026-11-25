    function renderOps() {
      renderLogbook(document.getElementById("ops"), {
        date: state.selected,
        onSaved: () => { invalidate(); render(); }
      });
    }
