export default function PdfViewer({ url, title }: { url: string; title: string }) {
  if (navigator.pdfViewerEnabled === false) {
    return <p className="notice" role="status">浏览器未启用 PDF 阅读器，请下载原文件查看。</p>
  }
  return <iframe className="pdf-viewer" src={url} title={`PDF：${title}`} />
}
