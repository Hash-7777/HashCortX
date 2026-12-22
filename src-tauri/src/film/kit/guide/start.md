A film is one page, index.html, in a folder of the project that holds nothing else but the film's own pictures, fonts and sounds. The app opens it in a hidden browser and asks it for one instant after another, so it draws any time t it is given and keeps no clock of its own.
1. Settle the brief with the person: what it shows, how long, which shape, music or none. One visual idea, real material, no invented claims or screens. Words are read on the screen: there is no generated speech.
2. Write index.html from the page below with write_file. Set fps and duration, compose for each shape in layout(shape), draw in render(t), and give boxes(t) the place of every line of text so it can be checked. Name the cuts in cuts.
3. The page loads .kit/film.js, which the app supplies: do not write that file. Read chapter kit for what it draws with. Anything from the web is refused, so keep every asset in the folder.
4. Look at it with film_render mode stills, times first and then every cut_page. Mend the first thing it reports and look again.
5. Make mode preview, then final once the person is happy with it. Write music with film_score and pass its mix.wav as audio.
Chapters worth reading when needed: shots, timing, text, camera, 3d, sync, music, checks, formats, banned.
