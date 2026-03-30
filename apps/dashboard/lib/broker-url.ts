'use client'

import { useEffect, useState } from 'react'

const STORAGE_KEY = 'broker.baseUrl'

export function defaultBrokerBaseUrl() {
  return (process.env.NEXT_PUBLIC_BROKER_URL ?? 'http://127.0.0.1:4318').replace(/\/+$/, '')
}

export function normalizeBrokerUrl(value: string) {
  return value.trim().replace(/\/+$/, '')
}

export function useBrokerUrl(defaultValue = defaultBrokerBaseUrl()) {
  const normalizedDefault = normalizeBrokerUrl(defaultValue)
  const [brokerUrl, setBrokerUrl] = useState(normalizedDefault)
  const [draftBrokerUrl, setDraftBrokerUrl] = useState(normalizedDefault)

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY)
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
    window.localStorage.setItem(STORAGE_KEY, nextUrl)
  }

  function resetBrokerUrl() {
    setBrokerUrl(normalizedDefault)
    setDraftBrokerUrl(normalizedDefault)
    window.localStorage.removeItem(STORAGE_KEY)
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
