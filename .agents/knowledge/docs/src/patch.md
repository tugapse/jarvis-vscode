## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| Patching Utility | [src/patch.ts](/src/patch.ts) |

This component provides a robust utility for applying text patches to source code files. It defines structures to represent a "Hunk"—a specific block of text to be searched for and replaced—and implements logic to parse these patches from a standardized format. Its primary responsibility is to accurately modify source code by replacing exact or contextually matched blocks of text while preserving the surrounding content.

This utility functions as a core low-level transformation service within the application architecture. It is designed to be used by higher-level components, such as those responsible for automated code updates or diff application, ensuring that changes are applied deterministically based on the rules defined in the patch format.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `Hunk` | Interface | Defines a single patch operation containing the `search` string and the `replace` string. |
| `PatchResult` | Interface | Holds the outcome of applying a patch, including the resulting text, count of applied hunks, and lists of errors/notes. |
| `isPatch` | Function | Checks if a given string of code conforms to the patch file format by looking for the SEARCH marker. |
| `parsePatch` | Function | Parses a string containing patch directives into an array of `Hunk` objects. |
| `applyPatch` | Function | Iteratively applies all hunks in sequence to the original code string, returning a `PatchResult`. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The system first parses the patch into `Hunk` objects. The `applyPatch` function iterates over these hunks, attempting to apply each one using `applyHunk`. `applyHunk` attempts an exact string match first. If that fails, it performs a line-by-line, context-aware match, attempting to preserve indentation by re-indenting the replacement text based on the context of the original search block.
- **Side Effects:** None. The component operates purely on string manipulation of the input code.
- **Error Handling:** `applyPatch` collects errors and notes for each hunk. If a hunk fails to apply (either due to an exact match failure or a contextual match failure), it records the error and skips to the next hunk, allowing subsequent patches to still be attempted on the partially modified text.

## 4. Dependencies & Configuration
**Environment & Configuration:**
No environment variables or external configurations required.

**Module Dependencies:**
- **Standard/External:** None
- **Internal:** None
