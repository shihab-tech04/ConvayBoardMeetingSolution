# Certified renderer v3 sources

These source files are the print inputs from Main commit
`072b29e2a78fd4c62e10eb316cfae8d4847ac3fb`. The private image overlays them
only while building the currently deployed `convay-agenda-print-v3` renderer.
The normal application build uses the current source tree.

The image fingerprint check must continue to match the SQL certification and
the real Chromium smoke test must pass. Updating the print presentation
requires a coordinated new certification; do not change the existing SQL
fingerprints to make a changed image pass. The application preview can evolve
independently, so visual parity with newly changed previews is not implied by
this compatibility snapshot.
