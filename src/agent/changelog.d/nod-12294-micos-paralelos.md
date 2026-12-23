### Fixed

- After a Mico finishes a supported read-only terminal check on a dedicated computer, another task can use the computer while the first waits for an answer.
- When another task is using the computer, the Mico tells you it is busy when sharing files, applying Windows project patches, generating local images or rendering local videos.
- A Mico can keep working when another task holds the screen. It only asks you to take control once the desktop is ready. Pi waits for that decision before starting later actions in the same step.
