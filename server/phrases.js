// Small supervised multinomial Naive Bayes model. Only intent comes from the text.
// Order facts and the words describing them come exclusively from tool outputs.
const examples = {
  location: [
    'where is my order',
    'where is the rider',
    'show live location',
    'what is the status',
    'track my food',
    'when will it arrive',
    'how long until delivery',
    'eta time',
    'order kahan hai'
  ],
  delay: [
    'why is it late',
    'why is my food delayed',
    'what is the delay reason',
    'taking too long',
    'order still not arrived',
    'why is my rider slow',
    'what went wrong',
    'itna late kyun hai'
  ]
}
const terms = (s) => s.toLowerCase().match(/[a-z]+/g) || []
const training = Object.entries(examples).map(([name, rows]) => [name, terms(rows.join(' '))])
const vocab = new Set(training.flatMap(([, words]) => words))
export function intent(question) {
  const tokens = terms(question).filter((t) => vocab.has(t))
  const scores = training.map(([name, words]) => [
    name,
    tokens.reduce(
      (score, t) =>
        score + Math.log((1 + words.filter((w) => w === t).length) / (words.length + vocab.size)),
      0
    )
  ])
  return scores.sort((a, b) => b[1] - a[1])[0][0]
}
