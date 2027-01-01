// The simulated model answers a review through the tool the server offers.
export const reviewReply = (id: string, text: string) =>
  JSON.stringify({
    id,
    choices: [
      {
        message: {
          tool_calls: [
            {
              id: 'one',
              function: {
                name: 'answer_review',
                arguments: JSON.stringify({ usable: true, answer: text }),
              },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 10, cost: 0.002 },
  })
