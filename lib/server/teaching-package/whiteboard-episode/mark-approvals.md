# Reviewed mark approvals

Set `WHITEBOARD_MARK_APPROVALS_FILE` in the server environment to the absolute path of a locally maintained, independently reviewed JSON artifact. Keep this file under server operator control. Neither the classroom Writer nor a client provides its location or contents.

```json
{
  "formatVersion": 1,
  "imageRegions": [
    {
      "contentRevisionId": "book-revision",
      "sourceUnitId": "approved-unit",
      "sourceTextSha256": "<SHA-256 of exact retained unit text, UTF-8>",
      "contentResourceId": "approved-source",
      "assetId": "approved-figure",
      "assetSha256": "<SHA-256 of source image bytes>",
      "region": "verified-curve",
      "area": {"x":0.1,"y":0.2,"w":0.5,"h":0.4},
      "path": [{"x":0.1,"y":0.2},{"x":0.6,"y":0.6}]
    }
  ],
  "cancellationSteps": [
    {
      "contentRevisionId": "book-revision",
      "sourceUnitId": "approved-unit",
      "sourceTextSha256": "<SHA-256 of exact retained unit text, UTF-8>",
      "id": "verified-cancellation",
      "equationLatex": "\\frac{6x}{6}",
      "terms": [{"math":"6","occurrence":1},{"math":"6","occurrence":2}]
    }
  ]
}
```

Coordinates and paths are fractions of the original asset. Omit path for a region with no verified trace. Cancellation terms use exact LaTeX fragments, with the occurrence counted in authored source order. The reviewed equation must be the exact live equation on the board when the cancellation is taught.

Only matching cited units, revisions, source digests, and approved visual-manifest entries are admitted. The engine resolves region geometry to the displayed crop and rejects missing or uncertain targets. An absent file setting grants no region or cancellation approvals. A configured but unreadable or malformed file raises an error.
