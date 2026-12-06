"""Clearly labelled SYNTHETIC demonstration complaints, timestamped relative to first launch."""
import random, time
from . import store

# Invented localities placed on an arbitrary coordinate grid; they do not describe real events.
LOCALITIES = {"Riverside Ward": (18.520, 73.856), "Market Yard": (18.492, 73.868), "Lake View": (18.548, 73.826),
              "Industrial East": (18.510, 73.925), "Hill Colony": (18.560, 73.890), "Old Town": (18.515, 73.805)}

# (locality, kind, days ago, text)
ROWS = """
R c 9 Sewage is mixing with drinking water in my locality.
R c 6 The tap water is brown and smells foul since 3 days
R c 5 Drain near the pipeline is overflowing onto our lane
R c 4 What comes out of our kitchen pipe is muddy and has worms in it
R c 2 Manhole is spilling filthy black liquid next to the hand pump
R h 6 I have fever, loose motions and stomach pain for two days.
R h 5 My son has been throwing up since yesterday and feels very weak.
R h 5 I keep rushing to the toilet with watery stools since last night
R h 4 Severe vomiting and diarrhoea from past 2 days
R h 3 Stomach cramps and loose motion, my daughter is dehydrated with a dry mouth
R h 3 vomitting and diarhea since yesterday, pls help
R h 2 My tummy has been cramping badly and I feel like puking
R h 1 High fever with loose stools for 2 days
R h 1 I can't keep any food down, everything comes back out
R h 0 Three people at home have watery motions and mild fever
R h 12 Mild headache after working late
M c 22 Rainwater has been standing in the empty plot for two weeks
M c 16 Swarms of mosquitoes every evening near the market drain
M c 10 Stagnant water behind the vegetable sheds, larvae can be seen
M c 8 Garbage has not been collected for ten days and is rotting
M h 8 High fever with severe joint pain and red spots on skin since 4 days
M h 6 Shivering and high temperature every evening, body aches all over
M h 5 Child is burning up and shaking with cold
M h 3 Fever, headache and unbearable joint pain for 3 days
M h 2 No cough but I have fever and rash since yesterday
M h 9 Feeling nauseous whenever I pass the rubbish heap, upset stomach pain
M h 14 I twisted my ankle on the stairs and it is swollen
I c 13 Factory chimneys release thick black fumes all night
I c 7 People are burning plastic and waste near the school every day
I c 4 Construction work is throwing clouds of dust into our houses
I c 1 Chemical smell in air from the industrial unit, smoke everywhere
I c 11 The streetlight on our road is not working
I h 11 Eyes are burning and I am coughing a lot for a week
I h 7 I cannot breathe properly and there is a whistling sound in my chest
I h 5 Constant coughing and sore throat since 3 days
I h 4 My asthma is worse, gasping for air at night
I h 3 Throat irritation and watery eyes every morning
I h 1 Dry cough and chest tightness since yesterday
I h 0 No fever, but I have a bad cough for 5 days
I h 8 I need information about vaccination timings
L c 18 The walls of the government quarters are covered in black fungus due to seepage
L c 12 A pack of stray dogs is chasing children near the park
L c 5 Big potholes on the main road are damaging vehicles
L h 9 Sneezing and wheezing whenever I am inside the house for two weeks
L h 6 Persistent cough, our flat smells damp
L h 11 A street dog bit my leg while I was walking
L h 2 My child was bitten by a dog near the park today
L h 4 My knee was injured while playing cricket last year, all fine now
H c 8 Whole lane is submerged after heavy downpour and water entered homes
H c 6 Flood water has not drained, we are wading to reach the road
H c 3 The bus stop bench is broken
H h 4 Itchy red patches on my legs after walking through the water
H h 3 Fever and muscle pain for 2 days
H h 2 Skin rash and itching since yesterday
H h 1 I do not have vomiting or diarrhoea, only a headache
O c 20 Loudspeakers blare until 2 am every night
O c 9 Roadside stalls are selling food kept uncovered with flies all over
O c 4 Illegal parking blocks the lane every morning
O h 15 I am unable to sleep at night for the past two weeks
O h 7 Vomiting and stomach ache after eating at a roadside stall
O h 6 Food poisoning symptoms, loose motions since yesterday
O h 3 I am feeling perfectly healthy
R c 40 Garbage piling up at the corner
L h 33 Seasonal sneezing and runny nose
I c 30 Brick kiln smoke is polluting the air
I h 28 Wheezing and difficulty breathing
M c 1 Drain water is stagnating again and mosquito breeding has increased
"""


def seed():
    rng = random.Random(7)
    now = time.time()
    keys = {n[0]: n for n in LOCALITIES}
    # Keep a small, coherent starting dataset; existing databases are untouched.
    demo_rows = [
        "R c 9 Sewage is mixing with drinking water in my locality.",
        "R h 6 I have fever, loose motions and stomach pain for two days.",
        "I c 7 People are burning plastic and waste near the school every day",
        "I h 5 Constant coughing and sore throat since 3 days",
        "H h 2 Skin rash and itching since yesterday",
    ]
    for line in demo_rows:
        loc, kind, days, text = line.split(" ", 3)
        name = keys[loc]
        lat, lon = LOCALITIES[name]
        ts = now - float(days) * 86400 - rng.uniform(0.5, 9) * 3600
        store.add("health" if kind == "h" else "civic", text, name, lat + rng.uniform(-.003, .003), lon + rng.uniform(-.003, .003), ts, synthetic=True)
