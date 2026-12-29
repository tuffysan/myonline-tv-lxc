package ink.nilsson.myonlinetv

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl

class GuideModelTest {
    private val now=Instant.parse("2026-12-29T10:00:00Z")
    private val zone=ZoneId.of("Europe/Stockholm")
    private fun channel(id:String,number:String,key:String=id,group:String="Sweden")=
        TvItem(id=id,title=id,number=number,key=key,group=group,kind="live")

    @Test fun allVisibleChannelsStayInNumericOrderEvenWithoutEpg(){
        val channels=GuideModel.visible(listOf(channel("Kanal 5","5"),channel("SVT1","1"),channel("TV4","4"),
            channel("SVT2","2"),channel("Hidden","3","hidden"),channel("Kids","6",group="Kids")),
            ChannelVisibility(hiddenGroups=setOf("kids"),hiddenKeys=setOf("HIDDEN"),aliases=mapOf("TV4" to "TV 4")))
        assertEquals(listOf("SVT1","SVT2","TV 4","Kanal 5"),channels.map{it.title})
        val schedule=listOf(TvProgramme(" svt1 ", "News", now.minusSeconds(600),now.plusSeconds(1800)),
            TvProgramme("SVT1","News",now.minusSeconds(600),now.plusSeconds(1800)),
            TvProgramme("SVT1","Later",now.plusSeconds(1800),now.plusSeconds(3600)))
        val rows=GuideModel.rows(channels,schedule,GuideWindow.NOW,now,zone,"No EPG")
        assertEquals(4,rows.size)
        assertTrue(rows[0].subtitle.contains("Now"))
        assertEquals(1,rows[0].subtitle.split("News").size-1)
        assertTrue(rows[0].subtitle.contains("Later"))
        assertEquals("No EPG",rows[1].subtitle)
        assertEquals("SVT2",rows[1].key)
        assertTrue(GuideModel.matches(rows[1],"2"))
        assertTrue(GuideModel.matches(rows[0],"news"))
        assertEquals("Kanal 5",GuideModel.step(channels,"SVT1",-1)?.key)
        assertEquals("SVT1",GuideModel.step(channels,"Kanal 5",1)?.key)
    }
    @Test fun windowUsesLocalTvTime(){
        assertEquals(Instant.parse("2026-12-29T17:00:00Z"),GuideWindow.TONIGHT.start(now,zone))
        assertEquals(Instant.parse("2026-12-29T23:00:00Z"),GuideWindow.TOMORROW.start(now,zone))
    }
    @Test fun cookiesAreOriginAndPathScopedAndMerged(){
        val jar=MemoryCookieJar()
        val a="https://tv.example.com:8443/api/login".toHttpUrl()
        val b="https://tv.example.com:9443/api/channels".toHttpUrl()
        val token=Cookie.Builder().name("auth").value("test-token").hostOnlyDomain("tv.example.com").path("/api").secure().build()
        jar.saveFromResponse(a,listOf(token))
        val other=Cookie.Builder().name("other").value("test-value").hostOnlyDomain("tv.example.com").path("/").secure().build()
        jar.saveFromResponse(a,listOf(other))
        assertEquals(2,jar.loadForRequest(a).size)
        assertEquals(1,jar.loadForRequest("https://tv.example.com:8443/other".toHttpUrl()).size)
        assertTrue(jar.loadForRequest(b).isEmpty())
        assertTrue(jar.loadForRequest("http://tv.example.com:8443/api".toHttpUrl()).isEmpty())
        jar.clear();assertTrue(jar.loadForRequest(a).isEmpty())
    }
    @Test fun localHttpAndSameOriginGuard(){
        assertEquals("http://192.168.1.10:8080",ServerSession.normalizeServer("http://192.168.1.10:8080/"))
        assertEquals("https://tv.example.com/api/live",ServerSession.absolute("https://tv.example.com","/api/live"))
        assertThrows(IllegalArgumentException::class.java){ServerSession.normalizeServer("http://tv.example.com")}
        assertThrows(IllegalArgumentException::class.java){ServerSession.absolute("https://tv.example.com","https://other.example.com/api")}
        assertThrows(IllegalArgumentException::class.java){ServerSession.absolute("https://tv.example.com","https://tv.example.com:444/api")}
    }
}
