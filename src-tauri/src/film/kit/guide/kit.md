Everything is on window.Motion. Times are seconds, progress runs 0 to 1, and the world is 1920 by 1080 with its middle at 960, 540.
Motion.seek(t): first line of render. It also makes Math.random repeat for the same t.
Motion.ease.settle, .inOutCubic, .linear (progress): an eased progress. Motion.cubicBezier(x1,y1,x2,y2) makes another.
Motion.keysAt([[0,10],[2,40]],t,'inOutCubic'): a number, or an object of numbers, between keys of [time, value].
Motion.carry(from,to,progress): one object moved from one place to the next. Reads x y z w h radius size rotate opacity.
Motion.fall(height,{at,gravity,bounce}): a thing dropped from height, in the page's units, at that second. .at(t) is its height above the ground then, .hits lists each landing as {t,force}, .rest is when it lies still. The same landings are the marks for film_score.
Motion.spring(t,{from,to,stiffness,damping}): where a thing on a spring is, t seconds after it is let go. Less damping swings longer.
Motion.camera(move,progress): a gentle move for a stage. push, pull, drift-left, drift-right or rise.
Motion.cameraAt([[time,x,y,zoom,yaw,pitch]],t): a camera between keys.
const stage=Motion.createStage(), made once. stage.draw(ctx,{camera,planes},Motion.viewFor(canvas.width,canvas.height)) draws flat cards in depth. A plane is {id,w,h,pose:{x,y,z,rx,ry,rz,s,o},paint(g){},radius,shadow}: turns in degrees, s its scale, o its opacity, paint drawing in its own w by h. stage.draw works in real pixels and leaves ctx as it found it.
Motion.textAt(text,t,start,end,'word' or 'line'): for each part its word, opacity and dy, to place with your own type.
Motion.readingTime(text): the seconds a line needs on the screen.
Motion.odometer(g,label,progress,size): a number rolling to its value, drawn round the middle. Set g.font and g.fillStyle first.
Motion.sequence([{id,beats}],fps,bpm): shots on a beat. It gives duration, cuts, marks and at(t) with the shot, its seconds and its progress.
Draw everything else with the canvas itself. There are no timers: setTimeout and requestAnimationFrame never move a film.
