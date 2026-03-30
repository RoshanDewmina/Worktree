'use client'

import { useEffect, useState } from 'react'

const LEGACY_STORAGE_KEY = 'broker.baseUrl'
const PRIMARY_STORAGE_KEY = 'worktree.baseUrl'

export function defaultBrokerBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_WORKTREE_URL ??
    process.env.NEXT_PUBLIC_BROKER_URL ??
    'http://127.0.0.1:4318'
  ).replace(/\/+$/, '')
}

export function normalizeBrokerUrl(value: string) {
  return value.trim().replace(/\/+$/, '')
}

export function useBrokerUrl(defaultValue = defaultBrokerBaseUrl()) {
  const normalizedDefault = normalizeBrokerUrl(defaultValue)
  const [brokerUrl, setBrokerUrl] = useState(normalizedDefault)
  const [draftBrokerUrl, setDraftBrokerUrl] = useState(normalizedDefault)

  useEffect(() => {
    const stored =
      window.localStorage.getItem(PRIMARY_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!stored) {
      setBrokerUrl(normalizedDefault)
      setDraftBrokerUrl(normalizedDefault)
      return
    }

    const normalized = normalizeBrokerUrl(stored)
    if (!normalized) {
      return
    }

    setBrokerUrl(normalized)
    setDraftBrokerUrl(normalized)
  }, [normalizedDefault])

  function saveBrokerUrl() {
    const nextUrl = normalizeBrokerUrl(draftBrokerUrl || normalizedDefault)
    setBrokerUrl(nextUrl)
    setDraftBrokerUrl(nextUrl)
    window.localStorage.setItem(PRIMARY_STORAGE_KEY, nextUrl)
    window.localStorage.removeItem(LEGACY_STORAGE_KEY)
  }

  function resetBrokerUrl() {
    setBrokerUrl(normalizedDefault)
    setDraftBrokerUrl(normalizedDefault)
    window.localStorage.removeItem(PRIMARY_STORAGE_KEY)
    window.localStorage.removeItem(LEGACY_STORAGE_KEY)
  }

  return {
    brokerUrl,
    draftBrokerUrl,
    setDraftBrokerUrl,
    saveBrokerUrl,
    resetBrokerUrl,
    usingCustomBrokerUrl: brokerUrl !== normalizedDefault,
    defaultBrokerUrl: normalizedDefault,
  }
}
