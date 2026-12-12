import React, { useEffect, useRef, useState } from 'react'

type OfficeKind = 'sheet' | 'doc' | 'slides'

async function createViewer(kind: OfficeKind, container: HTMLElement) {
  if (kind === 'sheet') {
    const [{ XlsxViewer }, { legacyXls }, { ods }] = await Promise.all([
      import('@silurus/ooxml/xlsx'), import('@silurus/ooxml-legacy-office/xls'), import('@silurus/ooxml-opendocument/ods'),
    ])
    return new XlsxViewer(container, { legacyXls, ods })
  }
  if (kind === 'slides') {
    const [{ PptxScrollViewer }, { legacyPpt }, { odp }] = await Promise.all([
      import('@silurus/ooxml/pptx'), import('@silurus/ooxml-legacy-office/ppt'), import('@silurus/ooxml-opendocument/odp'),
    ])
    return new PptxScrollViewer(container, { legacyPpt, odp, gap: 12 })
  }
  const [{ DocxScrollViewer }, { legacyDoc }, { odt }] = await Promise.all([
    import('@silurus/ooxml/docx'), import('@silurus/ooxml-legacy-office/doc'), import('@silurus/ooxml-opendocument/odt'),
  ])
  return new DocxScrollViewer(container, { legacyDoc, odt, gap: 12 })
}

export default function OfficePreview({ kind, bytes }: { kind: OfficeKind; bytes: ArrayBuffer }) {
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('Opening document…')
  useEffect(() => {
    const container = host.current
    setStatus('Opening document…')
    let viewer: Awaited<ReturnType<typeof createViewer>>
    let disposed = false
    async function open() {
      viewer = await createViewer(kind, container)
      if (disposed) return viewer.destroy()
      await viewer.load(bytes)
      if (!disposed) setStatus('')
    }
    open().catch(() => {
      if (!disposed) setStatus('Couldn’t display this document. It may be encrypted or use an unsupported format.')
    })
    return () => {
      disposed = true
      viewer?.destroy()
    }
  }, [bytes, kind])
  return (
    <div className="vc-office">
      <div className="vc-office" ref={host} />
      {status && <div className="vc-art-loading" role="status">{status}</div>}
    </div>
  )
}
