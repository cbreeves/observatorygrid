// SPDX-License-Identifier: Apache-2.0
// The Observation License (docs/design/request-responses.md §9.1): shown in full at the license step, written into
// each archive's LICENSE.txt, and recorded by version on every response. Changing the text bumps the version;
// existing responses keep theirs.
//
// DRAFT: this is the draft text from the design document, pending approval in T-069. T-077 replaces it with the
// approved text (and sets `draft` to false).

export interface ObservationLicense {
  /** Recorded on each response's license; the API refuses any other version. */
  version: string;
  /** ISO date the text takes effect. */
  effective: string;
  /** True until the text is approved (T-069, T-077). */
  draft: boolean;
  /** Plain text; paragraphs separated by blank lines. */
  text: string;
}

export const OBSERVATION_LICENSE: ObservationLicense = {
  version: '2026-12-09',
  effective: '2026-12-09',
  draft: true,
  text: `Observation License

This license applies to the images, calibration frames, video, timing data and other files you ("the Observer") submit in a response to a science request on ObservatoryGrid ("the Observations"). You keep the copyright and all other rights in your Observations, and you may use them in any way you like.

1. License to the researcher and their institution. When you submit a response, you grant to the researcher who published the request, and to the institution named on their approved researcher application (each a "Licensee"), a perpetual, worldwide, non-exclusive, royalty-free, transferable license to use, copy, process, modify, combine with other data, publish and distribute the Observations and works derived from them, for non-commercial purposes only. "Non-commercial" means not primarily intended for or directed towards commercial advantage or monetary compensation; publishing in scholarly journals, archives and conferences, and teaching, are non-commercial. A Licensee may transfer or sublicense this license only on these same terms, including the non-commercial limit.

2. License to ObservatoryGrid. You also grant ObservatoryGrid a perpetual, worldwide, non-exclusive, royalty-free license to store, copy, inspect, process and host the Observations, and to make them available to the Licensees, for as long as ObservatoryGrid keeps them, and to keep records of this license.

3. Credit. Licensees credit you as the request's credit policy states (co-authorship, acknowledgement, or none).

4. Your promises. You have the right to grant these licenses; the Observations are your own work or you have permission to submit them; and they contain no one else's personal data beyond what is normal in astronomical file headers.

5. File headers. Astronomical files often record your observing site's exact coordinates and your name in their headers. ObservatoryGrid doesn't change your files. If you don't want the researcher to learn your exact location, remove those values before uploading.

6. Withdrawal. Before you submit, you may delete your response and nothing is licensed. After you submit, these licenses can't be withdrawn. ObservatoryGrid keeps submitted Observations for one year after the request closes, then deletes its copies; Licensees keep what they downloaded.

7. No warranty. The Observations are provided as is, without warranty of any kind.`,
};

export const { version, effective, text } = OBSERVATION_LICENSE;
