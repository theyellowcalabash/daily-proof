// Rebuilds the exercise pool from Free Exercise DB (public domain, The Unlicense)
// plus the extra exercises listed below.
//   curl -LO https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json
//   node scripts/build-exercises.mjs exercises.json
import { readFileSync, writeFileSync } from 'node:fs';

const source = JSON.parse(readFileSync(process.argv[2], 'utf8'));

const RENAME = {
  Pushups: 'Push-Ups',
  Pullups: 'Pull-Ups',
  'Side Bridge': 'Side Plank',
  'Pushups (Close and Wide Hand Positions)': 'Push-Ups (Close and Wide Hand Positions)',
  'Plyo Kettlebell Pushups': 'Plyo Kettlebell Push-Ups',
};

const GROUPS = {
  abdominals: 'Core', 'lower back': 'Core',
  quadriceps: 'Legs', hamstrings: 'Legs', calves: 'Legs', glutes: 'Legs', adductors: 'Legs', abductors: 'Legs',
  chest: 'Chest', shoulders: 'Shoulders', traps: 'Shoulders', neck: 'Shoulders',
  biceps: 'Arms', triceps: 'Arms', forearms: 'Arms',
  lats: 'Back', 'middle back': 'Back',
};

const WEIGHTED = new Set(['barbell', 'dumbbell', 'machine', 'cable', 'kettlebells', 'e-z curl bar']);
const TIMED_NAME = /\b(plank|hold|hang\b(?!ing)|carry|walk|yoke|rope jumping|jumping jacks|balance board|wheel|crucifix)\b/i;
const NOT_TIMED = /\b(hang (power )?clean|hang snatch|manual hamstring|walking lunge|push up to side plank|from the hang)\b/i;

function goalType(x) {
  if (x.category === 'stretching' || x.category === 'cardio' || x.equipment === 'foam roll') return 'time';
  if (TIMED_NAME.test(x.name) && !NOT_TIMED.test(x.name)) return 'time';
  if (WEIGHTED.has(x.equipment)) return 'weight';
  if (x.force === 'static') return 'time';
  return 'reps';
}

const EXTRA = [
  ['Wall Sit', 'Legs', 'time', ['Lean your back flat against a wall and slide down until your knees are bent to 90 degrees.', 'Keep your feet flat and hold the position.']],
  ['Dead Hang', 'Back', 'time', ['Grip a pull-up bar with straight arms and lift your feet off the floor.', 'Hang with your shoulders engaged for the full time.']],
  ['Hollow Hold', 'Core', 'time', ['Lie on your back and press your lower back into the floor.', 'Lift your shoulders and straight legs a few centimetres and hold.']],
  ['L-Sit', 'Core', 'time', ['Support yourself on straight arms with your hands on the floor or parallel bars.', 'Lift straight legs in front of you and hold.']],
  ['Handstand Hold', 'Shoulders', 'time', ['Kick up into a handstand, using a wall for support if you need it.', 'Push tall through your shoulders and hold.']],
  ['High Knees', 'Cardio', 'time', ['Run on the spot, driving each knee up to hip height.', 'Stay light on the balls of your feet.']],
  ['Butt Kicks', 'Cardio', 'time', ['Jog on the spot, bringing each heel up towards your glutes.', 'Keep a quick, even rhythm.']],
  ['Shadow Boxing', 'Cardio', 'time', ['Stand in a boxing stance and throw punches at an imaginary opponent.', 'Keep your feet moving and your hands up.']],
  ['Swimming, Freestyle', 'Cardio', 'time', ['Swim continuous front crawl at a steady pace.', 'Rotate your body to breathe.']],
  ['Swimming, Breaststroke', 'Cardio', 'time', ['Swim continuous breaststroke at a steady pace.', 'Glide briefly after each kick.']],
  ['Walking, Outdoor', 'Cardio', 'time', ['Walk outside at a brisk pace that raises your heart rate slightly.']],
  ['Hiking', 'Cardio', 'time', ['Walk on trails or hills at a pace you can hold.', 'Bring water and suitable shoes.']],
  ['Bird Dog', 'Core', 'reps', ['Start on your hands and knees.', 'Reach one arm forward and the opposite leg back, pause, then switch sides.']],
  ['Russian Twist (Bodyweight)', 'Core', 'reps', ['Sit with your knees bent and lean back slightly.', 'Rotate your torso to touch the floor on each side.']],
  ['Flutter Kicks (On Back)', 'Core', 'reps', ['Lie on your back with straight legs just off the floor.', 'Kick up and down in small, quick movements.']],
  ['V-Up', 'Core', 'reps', ['Lie flat with your arms overhead.', 'Lift your legs and torso together to touch your toes, then lower with control.']],
  ['Shoulder Taps', 'Core', 'reps', ['Hold a high plank with your feet hip-width apart.', 'Tap each shoulder with the opposite hand without letting your hips sway.']],
  ['Pike Push-Up', 'Shoulders', 'reps', ['Start in a push-up position and lift your hips high.', 'Bend your elbows to lower your head towards the floor, then press up.']],
  ['Diamond Push-Up', 'Arms', 'reps', ['Place your hands together under your chest so your thumbs and index fingers form a diamond.', 'Lower your chest to your hands and press up.']],
  ['Knee Push-Up', 'Chest', 'reps', ['Do a push-up with your knees on the floor.', 'Keep a straight line from your knees to your head.']],
  ['Bodyweight Lunge', 'Legs', 'reps', ['Step forward and lower until both knees are bent to about 90 degrees.', 'Push back to standing and switch legs.']],
  ['Glute Bridge', 'Legs', 'reps', ['Lie on your back with your knees bent and feet flat.', 'Drive through your heels to lift your hips, squeeze, then lower.']],
  ['Calf Raise (Bodyweight)', 'Legs', 'reps', ['Stand tall and rise onto the balls of your feet.', 'Pause at the top, then lower slowly.']],
  ['Skater Jump', 'Legs', 'reps', ['Jump sideways from one foot to the other, landing softly.', 'Swing your arms for balance.']],
  ['Bear Crawl', 'Core', 'time', ['Start on your hands and feet with your knees just off the floor.', 'Crawl forward moving opposite hand and foot together.']],
  ['Downward Dog', 'Mobility', 'time', ['From your hands and knees, lift your hips up and back.', 'Press your heels towards the floor and relax your neck.']],
  ['Cobra Stretch', 'Mobility', 'time', ['Lie face down with your hands under your shoulders.', 'Gently press your chest up while keeping your hips on the floor.']],
  ['Yoga', 'Mobility', 'time', ['Follow any yoga flow for the full time.']],
  ['Pilates', 'Mobility', 'time', ['Follow any Pilates routine for the full time.']],
];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const all = source.map((x) => {
  const name = RENAME[x.name] ?? x.name.replace(/\bPushup\b/g, 'Push-Up').replace(/\bPullup\b/g, 'Pull-Up');
  const group =
    x.category === 'cardio' ? 'Cardio'
    : x.category === 'stretching' || x.equipment === 'foam roll' ? 'Mobility'
    : GROUPS[x.primaryMuscles[0]] ?? 'Other';
  const equipment = x.equipment === 'body only' ? 'No equipment' : x.equipment && x.equipment !== 'other' ? x.equipment[0].toUpperCase() + x.equipment.slice(1) : 'Other equipment';
  return { id: slug(name), name, group, equipment, goal: goalType(x), how: x.instructions };
});
const ids = new Set(all.map((x) => x.id));
for (const [name, group, goal, how] of EXTRA) {
  const id = slug(name);
  if (ids.has(id)) continue;
  all.push({ id, name, group, equipment: 'No equipment', goal, how });
  ids.add(id);
}
if (ids.size !== all.length) throw new Error('Duplicate exercise ids');
all.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync('server/data/exercises.json', JSON.stringify(all, null, 1) + '\n');
const count = (k) => all.reduce((m, x) => ((m[x[k]] = (m[x[k]] ?? 0) + 1), m), {});
console.log(all.length, 'exercises', count('group'), count('goal'));
