# Third-Party Notices

PulseGrid's original source code is licensed under the MIT License. This notice does not replace or modify the license terms of any third-party component.

PulseGrid uses or can interoperate with third-party software, including:

- FFmpeg
- Rubber Band Library and command-line tools
- Node.js
- Python
- Python packages declared in `pyproject.toml` and resolved in `uv.lock`, including NumPy, SciPy, librosa, SoundFile, Pedalboard, pydub, pyloudnorm, PyYAML, and their transitive dependencies
- Optional analysis and audio packages enabled by a user's environment, including packages listed under the `advanced` and `research` dependency groups
- Docker and Docker Compose when the Docker distribution is used

These projects are maintained by their respective authors and are distributed under their respective licenses. Exact license obligations may depend on the version, build configuration, enabled codecs, optional modules, and distribution method. In particular, an FFmpeg build's applicable terms can vary with the libraries and codecs included in that build. Rubber Band is also available under upstream open-source and commercial licensing arrangements; users and distributors must select and comply with the terms applicable to their use.

The PulseGrid source repository does not commit or redistribute FFmpeg, Rubber Band, Python, Node.js, or their compiled binaries. They are installed from the user's environment, package manager, or Docker image during setup/build. Python package source or wheels are obtained from their upstream distribution channels and are not stored in this repository.

For authoritative copyright notices, license texts, and source-code-offer requirements, consult the exact packages installed in your environment and the upstream projects:

- FFmpeg: <https://ffmpeg.org/legal.html>
- Rubber Band: <https://breakfastquay.com/rubberband/>
- Node.js: <https://github.com/nodejs/node/blob/main/LICENSE>
- Python: <https://docs.python.org/3/license.html>
- Python package metadata: <https://pypi.org/>

If you redistribute a Docker image, packaged application, or installer containing third-party binaries, you are responsible for including all notices, license texts, attribution, relinking information, corresponding source offers, or other materials required by those exact components. Review those obligations before public or commercial distribution.

Music uploaded to PulseGrid is user-provided content and is not licensed by this repository. You are responsible for having the rights required to use, perform, copy, or distribute that content.
