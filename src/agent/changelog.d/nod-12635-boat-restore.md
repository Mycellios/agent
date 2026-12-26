### Fixed

- Boat computers restore small files in batches and preserve Linux file names, including backslashes. Names outside UTF-8 are skipped with a warning so the rest of the workspace can load. A stalled startup times out and releases the run, keeping the saved workspace available for another attempt.
