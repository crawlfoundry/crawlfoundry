import assert from 'node:assert/strict'
import { test } from 'node:test'
import { germanTopics, topicTitle } from '../../apps/web/src/knowledge-topics.ts'
import { listTopics } from '../../packages/knowledge/src/index.ts'

test('every topic of the knowledge base has a German title and no title is left over', () => {
  const topics = listTopics()
  assert.deepEqual(Object.keys(germanTopics).sort(), topics.map((topic) => topic.topic).sort())
  const titles = Object.values(germanTopics)
  assert.ok(titles.every((title) => title.trim()))
  assert.equal(new Set(titles).size, titles.length)
  for (const topic of topics) {
    assert.equal(topicTitle(topic, 'de'), germanTopics[topic.topic])
    assert.equal(topicTitle(topic, 'en'), topic.title)
  }
})

test('a topic of a newer server keeps its own title', () => {
  assert.equal(topicTitle({ topic: 'new-topic', title: 'New topic' }, 'de'), 'New topic')
})
